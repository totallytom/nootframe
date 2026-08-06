import { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Alert,
  Animated,
  Dimensions,
  Image,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImagePicker from 'expo-image-picker';
import * as MediaLibrary from 'expo-media-library';
import { useVideoPlayer, VideoView } from 'expo-video';
import mobileAds, {
  AdsConsent,
  AdsConsentPrivacyOptionsRequirementStatus,
  BannerAd,
  BannerAdSize,
  TestIds,
  useInterstitialAd,
} from 'react-native-google-mobile-ads';
import Purchases, {
  PRODUCT_CATEGORY,
  type CustomerInfo,
  type PurchasesOfferings,
  type PurchasesPackage,
} from 'react-native-purchases';

const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get('window');

type FramePresetId = 'classic' | 'square' | 'tall' | 'wide' | 'circle';

type FramePreset = {
  id: FramePresetId;
  label: string;
  width: number;
  height: number;
  borderRadius: number;
  // Free/one-time users get the original single frame shape; every other
  // preset is the "Extra frame presets" Pro-plan perk (see PLANS below).
  pro: boolean;
};

const FRAME_PRESETS: FramePreset[] = [
  { id: 'classic', label: 'Classic', width: SCREEN_WIDTH * 0.78, height: SCREEN_HEIGHT * 0.42, borderRadius: 6, pro: false },
  { id: 'square', label: 'Square', width: SCREEN_WIDTH * 0.68, height: SCREEN_WIDTH * 0.68, borderRadius: 8, pro: true },
  { id: 'tall', label: 'Portrait', width: SCREEN_WIDTH * 0.58, height: SCREEN_HEIGHT * 0.58, borderRadius: 8, pro: true },
  { id: 'wide', label: 'Landscape', width: SCREEN_WIDTH * 0.88, height: SCREEN_HEIGHT * 0.26, borderRadius: 8, pro: true },
  {
    id: 'circle',
    label: 'Circle',
    width: SCREEN_WIDTH * 0.6,
    height: SCREEN_WIDTH * 0.6,
    borderRadius: (SCREEN_WIDTH * 0.6) / 2,
    pro: true,
  },
];
const DEFAULT_FRAME_PRESET = FRAME_PRESETS[0];

type Layer = 'background' | 'frame';

type TextOverlay = {
  id: string;
  layer: Layer;
  text: string;
  x: number;
  y: number;
};

type Entitlement = 'free' | 'oneTime' | 'subscription';
type PurchasablePlanId = 'oneTime' | 'subscription';

type PlanInfo = {
  id: PurchasablePlanId;
  title: string;
  price: string;
  tagline: string;
  features: string[];
};

const PLANS: PlanInfo[] = [
  {
    id: 'oneTime',
    title: 'Remove Watermark + Ads',
    price: '$4.99',
    tagline: 'One-time purchase',
    features: ['No watermark on exports', 'No ads', 'Yours forever'],
  },
  {
    id: 'subscription',
    title: 'Pro',
    price: '$2.99/mo',
    tagline: 'For power users',
    features: ['Everything in Remove Watermark + Ads', 'Frequent/unlimited exports', 'Extra frame presets'],
  },
];

const EXPORT_STORAGE_KEY = 'nookframe:exportTimestamps';
const FREE_EXPORT_LIMIT = 2;
const EXPORT_WINDOW_MS = 24 * 60 * 60 * 1000;

// Real Android AdMob ad units. iOS falls back to Google's test IDs since no
// iOS app/ad units have been created in AdMob yet.
const AD_BANNER_UNIT_ID = Platform.select({
  android: 'ca-app-pub-3981993675235210/1361448005',
  default: TestIds.BANNER,
});
const AD_INTERSTITIAL_UNIT_ID = Platform.select({
  android: 'ca-app-pub-3981993675235210/2674529675',
  default: TestIds.INTERSTITIAL,
});

// RevenueCat public SDK keys are store-specific — a 'goog_' key only validates
// on Android and an 'appl_' key only validates on iOS. No iOS key exists yet,
// so purchases fall back to the simulated flow (see confirmPurchase below) on
// iOS until one is created and dropped in here.
const REVENUECAT_ANDROID_API_KEY = 'goog_gJNzQmAgMYgprSSdOXopZrKxjzP';
const REVENUECAT_IOS_API_KEY = 'YOUR_REVENUECAT_IOS_KEY';
const REVENUECAT_API_KEY = Platform.select({
  ios: REVENUECAT_IOS_API_KEY,
  default: REVENUECAT_ANDROID_API_KEY,
});

// Maps RevenueCat entitlement identifiers back to this app's local Entitlement
// model. Assumes entitlements are named/contain 'oneTime' / 'subscription' in
// the RevenueCat dashboard, matching the same convention used for package
// identifiers in confirmPurchase below.
function deriveEntitlementFromCustomerInfo(customerInfo: CustomerInfo): Entitlement {
  const activeIdentifiers = Object.keys(customerInfo.entitlements.active);
  if (activeIdentifiers.some((id) => id.includes('subscription'))) return 'subscription';
  if (activeIdentifiers.some((id) => id.includes('oneTime'))) return 'oneTime';
  return 'free';
}

function getExportsWithinWindow(timestamps: number[]): number[] {
  const cutoff = Date.now() - EXPORT_WINDOW_MS;
  return timestamps.filter((timestamp) => timestamp > cutoff);
}

function formatDuration(ms: number): string {
  const totalMinutes = Math.max(1, Math.ceil(ms / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  return `${hours}h ${minutes}m`;
}

function AdBanner() {
  return (
    <View style={styles.adBanner}>
      <BannerAd
        unitId={AD_BANNER_UNIT_ID}
        size={BannerAdSize.BANNER}
        requestOptions={{ requestNonPersonalizedAdsOnly: true }}
      />
    </View>
  );
}

function useLoopingPlayer(uri: string | null) {
  return useVideoPlayer(uri, (player) => {
    player.loop = true;
    if (uri) {
      player.play();
    }
  });
}

async function pickVideo(): Promise<string | null> {
  const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (status !== 'granted') {
    Alert.alert('Permission required', 'Please allow access to your media library to pick a video.');
    return null;
  }

  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['videos'],
    quality: 1,
  });

  if (result.canceled || result.assets.length === 0) {
    return null;
  }

  return result.assets[0].uri;
}

function DraggableText({
  text,
  initialX,
  initialY,
  boundsWidth,
  boundsHeight,
  onDelete,
}: {
  text: string;
  initialX: number;
  initialY: number;
  boundsWidth: number;
  boundsHeight: number;
  onDelete: () => void;
}) {
  const pan = useRef(new Animated.ValueXY({ x: initialX, y: initialY })).current;
  // Absolute position (relative to the centered container), tracked ourselves
  // so drags can be clamped against the measured bubble size — otherwise a
  // user can drag text (especially in the small, clipped frame layer)
  // entirely out of view with no way to see/delete it afterward.
  const position = useRef({ x: initialX, y: initialY });
  const dragStart = useRef({ x: initialX, y: initialY });
  const [itemSize, setItemSize] = useState({ width: 0, height: 0 });

  const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        dragStart.current = { ...position.current };
      },
      onPanResponderMove: (_evt, gestureState) => {
        const maxX = Math.max(0, boundsWidth / 2 - itemSize.width / 2);
        const maxY = Math.max(0, boundsHeight / 2 - itemSize.height / 2);
        const nextX = clamp(dragStart.current.x + gestureState.dx, -maxX, maxX);
        const nextY = clamp(dragStart.current.y + gestureState.dy, -maxY, maxY);
        position.current = { x: nextX, y: nextY };
        pan.setValue({ x: nextX, y: nextY });
      },
      onPanResponderRelease: () => {},
    })
  ).current;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <View style={styles.textCenterWrapper} pointerEvents="box-none">
        <Animated.View
          onLayout={(event) => setItemSize(event.nativeEvent.layout)}
          style={[styles.textItem, { transform: pan.getTranslateTransform() }]}
          {...panResponder.panHandlers}
        >
          <Text style={styles.textItemLabel}>{text}</Text>
          <Pressable
            style={styles.textDeleteBadge}
            onPress={onDelete}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`Delete text "${text}"`}
          >
            <Text style={styles.textDeleteBadgeLabel}>×</Text>
          </Pressable>
        </Animated.View>
      </View>
    </View>
  );
}

function AppContent() {
  const insets = useSafeAreaInsets();
  const interstitial = useInterstitialAd(AD_INTERSTITIAL_UNIT_ID, { requestNonPersonalizedAdsOnly: true });
  const interstitialCloseResolverRef = useRef<(() => void) | null>(null);
  // Synchronous re-entrancy guard for handleExport — a ref (not state) so a
  // rapid double-tap is blocked even before React has re-rendered with the
  // 'isExporting' state update.
  const isExportingRef = useRef(false);

  const [backgroundUri, setBackgroundUri] = useState<string | null>(null);
  const [frameUri, setFrameUri] = useState<string | null>(null);
  const [backgroundMuted, setBackgroundMuted] = useState(false);
  const [frameMuted, setFrameMuted] = useState(false);
  const [textOverlays, setTextOverlays] = useState<TextOverlay[]>([]);
  const [textModalVisible, setTextModalVisible] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [draftLayer, setDraftLayer] = useState<Layer>('background');
  const [framePresetId, setFramePresetId] = useState<FramePresetId>(DEFAULT_FRAME_PRESET.id);
  const [framePresetModalVisible, setFramePresetModalVisible] = useState(false);

  const [entitlement, setEntitlement] = useState<Entitlement>('free');
  const [offerings, setOfferings] = useState<PurchasesOfferings | null>(null);
  const [pricingModalVisible, setPricingModalVisible] = useState(false);
  const [purchaseModalVisible, setPurchaseModalVisible] = useState(false);
  const [pendingPlan, setPendingPlan] = useState<PlanInfo | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [privacyOptionsRequired, setPrivacyOptionsRequired] = useState(false);

  const [exportTimestamps, setExportTimestamps] = useState<number[]>([]);
  const [exportLimitModalVisible, setExportLimitModalVisible] = useState(false);
  const [screen, setScreen] = useState<'editor' | 'confirm'>('editor');
  const [isSaving, setIsSaving] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  const backgroundPlayer = useLoopingPlayer(backgroundUri);
  const framePlayer = useLoopingPlayer(frameUri);

  useEffect(() => {
    backgroundPlayer.muted = backgroundMuted;
  }, [backgroundPlayer, backgroundMuted]);

  useEffect(() => {
    framePlayer.muted = frameMuted;
  }, [framePlayer, frameMuted]);

  useEffect(() => {
    AsyncStorage.getItem(EXPORT_STORAGE_KEY).then((raw) => {
      if (!raw) return;
      try {
        const parsed: number[] = JSON.parse(raw);
        setExportTimestamps(getExportsWithinWindow(parsed));
      } catch {
        // Ignore malformed/corrupt storage; treat as no prior exports.
      }
    });
  }, []);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        // Gathers/updates UMP consent info and shows Google's consent form if
        // required (EEA/UK users) — no-ops for users where consent isn't
        // required. Ads must not be requested until canRequestAds is true.
        await AdsConsent.gatherConsent();
        const consentInfo = await AdsConsent.getConsentInfo();
        if (cancelled) return;

        setPrivacyOptionsRequired(
          consentInfo.privacyOptionsRequirementStatus === AdsConsentPrivacyOptionsRequirementStatus.REQUIRED
        );

        if (consentInfo.canRequestAds) {
          mobileAds().initialize();
        }
      } catch {
        // If consent gathering fails (e.g. no network), don't request ads this
        // session rather than risk serving ads without required consent.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    interstitial.load();
  }, [interstitial.load]);

  useEffect(() => {
    if (interstitial.isClosed) {
      interstitialCloseResolverRef.current?.();
      interstitialCloseResolverRef.current = null;
      interstitial.load();
    }
  }, [interstitial.isClosed]);

  useEffect(() => {
    if (REVENUECAT_API_KEY.startsWith('YOUR_')) {
      // Not configured yet — purchases will use the simulated fallback.
      return;
    }
    Purchases.configure({ apiKey: REVENUECAT_API_KEY });

    // Restore whatever entitlement this device/account actually has on launch —
    // without this, a real purchase's Pro/unlocked status would reset to 'free'
    // every time the app restarts.
    Purchases.getCustomerInfo()
      .then((customerInfo) => setEntitlement(deriveEntitlementFromCustomerInfo(customerInfo)))
      .catch(() => {});

    const onCustomerInfoUpdate = (customerInfo: CustomerInfo) => {
      setEntitlement(deriveEntitlementFromCustomerInfo(customerInfo));
    };
    Purchases.addCustomerInfoUpdateListener(onCustomerInfoUpdate);

    Purchases.getOfferings()
      .then(setOfferings)
      .catch(() => setOfferings(null));

    return () => {
      Purchases.removeCustomerInfoUpdateListener(onCustomerInfoUpdate);
    };
  }, []);

  // accessibilityLiveRegion (used on the status text below) is Android-only,
  // so screen readers on iOS wouldn't otherwise hear these transitions.
  useEffect(() => {
    if (screen !== 'confirm' || !isExporting) return;
    AccessibilityInfo.announceForAccessibility(isSaving ? 'Saving to camera roll' : 'Preparing export');
  }, [screen, isExporting, isSaving]);

  const showInterstitialAndWait = (): Promise<void> => {
    return new Promise((resolve) => {
      if (!interstitial.isLoaded) {
        resolve();
        return;
      }

      // Safety net: if `show()` fails to actually open/close the ad (expired ad,
      // dropped connection, Play Services hiccup), the isClosed event never
      // fires and this promise would otherwise hang forever, permanently
      // blocking export. This timeout is generous enough to never trip during
      // a normal, fully-watched interstitial.
      let settled = false;
      const timeoutId = setTimeout(() => {
        settle();
      }, 45000);

      function settle() {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        interstitialCloseResolverRef.current = null;
        resolve();
      }

      interstitialCloseResolverRef.current = settle;
      interstitial.show();
    });
  };

  const handlePickBackground = async () => {
    const uri = await pickVideo();
    if (uri) setBackgroundUri(uri);
  };

  const handlePickFrame = async () => {
    const uri = await pickVideo();
    if (uri) setFrameUri(uri);
  };

  const handleCloseVideos = () => {
    setBackgroundUri(null);
    setFrameUri(null);
    setTextOverlays([]);
    setFramePresetId(DEFAULT_FRAME_PRESET.id);
  };

  const openTextModal = () => {
    setDraftText('');
    setDraftLayer('background');
    setTextModalVisible(true);
  };

  const confirmAddText = () => {
    const trimmed = draftText.trim();
    if (!trimmed) {
      setTextModalVisible(false);
      return;
    }
    const position =
      draftLayer === 'background' ? { x: 0, y: activeFramePreset.height / 2 + 40 } : { x: 0, y: 0 };
    setTextOverlays((prev) => [
      ...prev,
      { id: `${Date.now()}-${Math.random()}`, layer: draftLayer, text: trimmed, ...position },
    ]);
    setTextModalVisible(false);
  };

  const removeTextOverlay = (id: string) => {
    setTextOverlays((prev) => prev.filter((overlay) => overlay.id !== id));
  };

  const openPricingModal = () => setPricingModalVisible(true);

  const handleShowPrivacyOptions = () => {
    AdsConsent.showPrivacyOptionsForm().catch(() => {});
  };

  const selectPlan = (plan: PlanInfo) => {
    setPendingPlan(plan);
    setPricingModalVisible(false);
    setPurchaseModalVisible(true);
  };

  const cancelPurchase = () => {
    setPurchaseModalVisible(false);
    setPendingPlan(null);
  };

  const confirmPurchase = async () => {
    if (!pendingPlan) return;

    // Primary match: Play Console reports whether a product is a subscription
    // or a one-time (non-subscription) product as a structural fact, so this
    // works regardless of how the product/package is actually named.
    const matchesByCategory = (pkg: PurchasesPackage) =>
      pendingPlan.id === 'subscription'
        ? pkg.product.productCategory === PRODUCT_CATEGORY.SUBSCRIPTION
        : pkg.product.productCategory === PRODUCT_CATEGORY.NON_SUBSCRIPTION;

    // Fallback for the rare case productCategory isn't reported: assumes your
    // RevenueCat package/product identifiers contain 'oneTime' / 'subscription'.
    const matchesByIdentifier = (pkg: PurchasesPackage) =>
      pkg.identifier === pendingPlan.id || pkg.product.identifier.includes(pendingPlan.id);

    const availablePackages = offerings?.current?.availablePackages ?? [];
    const rcPackage = availablePackages.find(matchesByCategory) ?? availablePackages.find(matchesByIdentifier);

    if (rcPackage) {
      try {
        const { customerInfo } = await Purchases.purchasePackage(rcPackage);
        setEntitlement(deriveEntitlementFromCustomerInfo(customerInfo));
        setPurchaseModalVisible(false);
        setPendingPlan(null);
        Alert.alert('Purchase complete', `You're now on the ${pendingPlan.title} plan.`);
      } catch (error: any) {
        if (!error?.userCancelled) {
          Alert.alert('Purchase failed', error?.message ?? 'Something went wrong. Please try again.');
        }
      }
      return;
    }

    // Fallback while RevenueCat isn't fully configured yet (no API key, or no matching
    // package found in your offerings). Remove once real products are wired up.
    setEntitlement(pendingPlan.id);
    setPurchaseModalVisible(false);
    setPendingPlan(null);
    Alert.alert(
      'Purchase simulated',
      `You're now on the ${pendingPlan.title} plan (RevenueCat not fully configured yet — not a real charge).`
    );
  };

  const handleRestorePurchases = async () => {
    if (REVENUECAT_API_KEY.startsWith('YOUR_')) {
      Alert.alert('Not available', 'Purchases are not configured yet.');
      return;
    }
    setIsRestoring(true);
    try {
      const customerInfo = await Purchases.restorePurchases();
      const restored = deriveEntitlementFromCustomerInfo(customerInfo);
      setEntitlement(restored);
      Alert.alert(
        restored === 'free' ? 'Nothing to restore' : 'Purchases restored',
        restored === 'free'
          ? "We couldn't find any previous purchases for this account."
          : "Your previous purchase has been restored."
      );
    } catch (error: any) {
      Alert.alert('Restore failed', error?.message ?? 'Could not restore purchases.');
    } finally {
      setIsRestoring(false);
    }
  };

  const isPro = entitlement === 'subscription';
  const showAds = entitlement === 'free';
  const recentExports = getExportsWithinWindow(exportTimestamps);
  const remainingExports = FREE_EXPORT_LIMIT - recentExports.length;
  const canExport = isPro || remainingExports > 0;
  const activeFramePreset =
    FRAME_PRESETS.find((preset) => preset.id === framePresetId) ?? DEFAULT_FRAME_PRESET;

  const openFramePresetModal = () => setFramePresetModalVisible(true);

  const selectFramePreset = (preset: FramePreset) => {
    if (preset.pro && !isPro) {
      setFramePresetModalVisible(false);
      setPricingModalVisible(true);
      return;
    }
    setFramePresetId(preset.id);
    setFramePresetModalVisible(false);
  };

  const saveVideosToLibrary = async (): Promise<boolean> => {
    const mediaPermission = await MediaLibrary.requestPermissionsAsync();
    if (!mediaPermission.granted) {
      Alert.alert('Permission required', 'Allow access to save videos to your camera roll.');
      return false;
    }

    setIsSaving(true);
    try {
      if (backgroundUri) {
        await MediaLibrary.saveToLibraryAsync(backgroundUri);
      }
      if (frameUri) {
        await MediaLibrary.saveToLibraryAsync(frameUri);
      }
      return true;
    } catch (error: any) {
      Alert.alert('Save failed', error?.message ?? 'Could not save the videos to your camera roll.');
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  const handleExport = async () => {
    // Guard against rapid double-taps: the button stays rendered (and
    // tappable) through the ad-wait phase below, before isSaving ever flips
    // true, so without this a fast double-tap could bypass the free-tier
    // export cap or trigger duplicate saves/ad shows.
    if (isExportingRef.current) return;

    if (!canExport) {
      setExportLimitModalVisible(true);
      return;
    }

    isExportingRef.current = true;
    setIsExporting(true);
    try {
      if (showAds) {
        await showInterstitialAndWait();
      }

      const saved = await saveVideosToLibrary();
      if (!saved) return;

      const nextTimestamps = [...recentExports, Date.now()];
      setExportTimestamps(nextTimestamps);
      AsyncStorage.setItem(EXPORT_STORAGE_KEY, JSON.stringify(nextTimestamps));

      const remainingAfter = FREE_EXPORT_LIMIT - nextTimestamps.length;
      Alert.alert(
        'Saved',
        isPro
          ? 'Videos saved to your camera roll (Pro: unlimited exports).'
          : `Videos saved to your camera roll. ${Math.max(0, remainingAfter)} export${remainingAfter === 1 ? '' : 's'} left in the next 24h.`,
        [{ text: 'OK', onPress: () => setScreen('editor') }]
      );
    } finally {
      isExportingRef.current = false;
      setIsExporting(false);
    }
  };

  const upgradeFromExportLimit = () => {
    setExportLimitModalVisible(false);
    setPricingModalVisible(true);
  };

  const oldestRecentExport = recentExports.length > 0 ? Math.min(...recentExports) : null;
  const nextExportAvailableInMs = oldestRecentExport !== null ? oldestRecentExport + EXPORT_WINDOW_MS - Date.now() : 0;

  const bothSelected = backgroundUri && frameUri;
  const backgroundTextOverlays = textOverlays.filter((overlay) => overlay.layer === 'background');
  const frameTextOverlays = textOverlays.filter((overlay) => overlay.layer === 'frame');

  return (
    <View style={styles.container}>
      <StatusBar style="light" hidden />

      {backgroundUri && (
        <VideoView
          player={backgroundPlayer}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          nativeControls={false}
          surfaceType="textureView"
        />
      )}

      {backgroundTextOverlays.map((overlay) => (
        <DraggableText
          key={overlay.id}
          text={overlay.text}
          initialX={overlay.x}
          initialY={overlay.y}
          boundsWidth={SCREEN_WIDTH}
          boundsHeight={SCREEN_HEIGHT}
          onDelete={() => removeTextOverlay(overlay.id)}
        />
      ))}

      {frameUri && (
        <View style={styles.frameWrapper} pointerEvents="box-none">
          <View
            style={[
              styles.frame,
              {
                width: activeFramePreset.width,
                height: activeFramePreset.height,
                borderRadius: activeFramePreset.borderRadius,
              },
            ]}
          >
            <VideoView
              player={framePlayer}
              style={StyleSheet.absoluteFill}
              contentFit="cover"
              nativeControls={false}
              surfaceType="textureView"
            />
            {frameTextOverlays.map((overlay) => (
              <DraggableText
                key={overlay.id}
                text={overlay.text}
                initialX={overlay.x}
                initialY={overlay.y}
                boundsWidth={activeFramePreset.width}
                boundsHeight={activeFramePreset.height}
                onDelete={() => removeTextOverlay(overlay.id)}
              />
            ))}
          </View>
        </View>
      )}

      {screen === 'editor' && !bothSelected && (
        <View style={styles.pickerOverlay}>
          <Image
            source={require('./assets/raccon_icon.png')}
            style={styles.brandIcon}
            accessibilityElementsHidden
            importantForAccessibility="no"
          />
          <Text style={styles.title} accessibilityRole="header">
            NootFrame - Layered Video
          </Text>
          <Text style={styles.subtitle}>Choose a background video and a video for the centered frame.</Text>

          <Pressable
            style={styles.pickButton}
            onPress={handlePickBackground}
            accessibilityRole="button"
            accessibilityLabel={backgroundUri ? 'Change background video' : 'Choose background video'}
          >
            <Text style={styles.pickButtonText}>
              {backgroundUri ? 'Change background video' : 'Choose background video'}
            </Text>
          </Pressable>

          <Pressable
            style={styles.pickButton}
            onPress={handlePickFrame}
            accessibilityRole="button"
            accessibilityLabel={frameUri ? 'Change frame video' : 'Choose frame video'}
          >
            <Text style={styles.pickButtonText}>
              {frameUri ? 'Change frame video' : 'Choose frame video'}
            </Text>
          </Pressable>
        </View>
      )}

      {screen === 'editor' && bothSelected && (
        <View style={[styles.controls, { bottom: insets.bottom + 32 }]}>
          <View style={styles.controlsRow}>
            <Pressable
              style={styles.controlButton}
              onPress={handlePickBackground}
              accessibilityRole="button"
              accessibilityLabel="Change background video"
            >
              <Text style={styles.controlButtonText}>Background</Text>
            </Pressable>
            <Pressable
              style={styles.controlButton}
              onPress={handlePickFrame}
              accessibilityRole="button"
              accessibilityLabel="Change frame video"
            >
              <Text style={styles.controlButtonText}>Frame</Text>
            </Pressable>
            <Pressable
              style={styles.controlButton}
              onPress={openTextModal}
              accessibilityRole="button"
              accessibilityLabel="Add text"
            >
              <Text style={styles.controlButtonText}>Add Text</Text>
            </Pressable>
          </View>
          <View style={styles.controlsRow}>
            <Pressable
              style={styles.controlButton}
              onPress={openFramePresetModal}
              accessibilityRole="button"
              accessibilityLabel={`Frame shape, ${activeFramePreset.label}`}
            >
              <Text style={styles.controlButtonText}>Shape: {activeFramePreset.label}</Text>
            </Pressable>
          </View>
          <View style={styles.controlsRow}>
            <Pressable
              style={styles.controlButton}
              onPress={() => setBackgroundMuted((m) => !m)}
              accessibilityRole="switch"
              accessibilityLabel="Background sound"
              accessibilityState={{ checked: !backgroundMuted }}
            >
              <Text style={styles.controlButtonText}>{backgroundMuted ? '🔇' : '🔊'} BG</Text>
            </Pressable>
            <Pressable
              style={styles.controlButton}
              onPress={() => setFrameMuted((m) => !m)}
              accessibilityRole="switch"
              accessibilityLabel="Frame sound"
              accessibilityState={{ checked: !frameMuted }}
            >
              <Text style={styles.controlButtonText}>{frameMuted ? '🔇' : '🔊'} Frame</Text>
            </Pressable>
            <Pressable
              style={styles.controlButton}
              onPress={handleCloseVideos}
              accessibilityRole="button"
              accessibilityLabel="Close videos"
              accessibilityHint="Clears the background and frame videos and any added text"
            >
              <Text style={styles.controlButtonText}>Close</Text>
            </Pressable>
          </View>
          <View style={styles.controlsRow}>
            <Pressable
              style={styles.exportButton}
              onPress={() => setScreen('confirm')}
              accessibilityRole="button"
              accessibilityLabel={`Confirm and export, ${
                isPro ? 'unlimited exports remaining' : `${Math.max(0, remainingExports)} exports left today`
              }`}
            >
              <Text style={styles.exportButtonText}>
                Confirm & Export {isPro ? '(Pro • Unlimited)' : `(${Math.max(0, remainingExports)} left today)`}
              </Text>
            </Pressable>
          </View>
        </View>
      )}

      {screen === 'confirm' && (
        <View style={styles.confirmOverlay} pointerEvents="box-none">
          <View style={[styles.confirmTopBar, { paddingTop: insets.top + 12 }]}>
            <Pressable
              style={styles.backButton}
              onPress={() => setScreen('editor')}
              disabled={isExporting}
              accessibilityRole="button"
              accessibilityLabel="Back to editor"
              accessibilityState={{ disabled: isExporting }}
            >
              <Text style={styles.backButtonText}>‹ Back</Text>
            </Pressable>
          </View>

          <View style={[styles.confirmBottomBar, { paddingBottom: insets.bottom + 32 }]}>
            {isExporting ? (
              <Text
                style={styles.confirmStatusText}
                accessibilityLiveRegion="polite"
                accessibilityRole="text"
              >
                {isSaving ? 'Saving to camera roll…' : 'Preparing export…'}
              </Text>
            ) : (
              <>
                <Text style={styles.confirmStatusText}>
                  {isPro ? 'Pro • unlimited exports' : `${Math.max(0, remainingExports)} export${remainingExports === 1 ? '' : 's'} left today`}
                </Text>
                <Pressable
                  style={styles.exportButton}
                  onPress={handleExport}
                  accessibilityRole="button"
                  accessibilityLabel="Export"
                  accessibilityHint={
                    isPro ? 'Unlimited exports remaining' : `${Math.max(0, remainingExports)} exports left today`
                  }
                >
                  <Text style={styles.exportButtonText}>Export</Text>
                </Pressable>
              </>
            )}
          </View>
        </View>
      )}

      <View style={[styles.upgradeBadgeWrapper, { top: insets.top + 12 }]} pointerEvents="box-none">
        <Pressable
          style={styles.upgradeBadge}
          onPress={openPricingModal}
          accessibilityRole="button"
          accessibilityLabel={
            entitlement === 'free'
              ? 'Upgrade, view pricing'
              : entitlement === 'oneTime'
                ? 'Unlocked, view pricing'
                : 'Pro plan, view pricing'
          }
        >
          <Text style={styles.upgradeBadgeText}>
            {entitlement === 'free' ? '⭐ Upgrade' : entitlement === 'oneTime' ? '✓ Unlocked' : '✓ Pro'}
          </Text>
        </Pressable>
      </View>

      <Modal visible={textModalVisible} transparent animationType="fade" onRequestClose={() => setTextModalVisible(false)}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.modalBackdrop}
        >
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle} accessibilityRole="header">
              Add text
            </Text>

            <TextInput
              style={styles.modalInput}
              placeholder="Type something..."
              placeholderTextColor="#888"
              value={draftText}
              onChangeText={setDraftText}
              autoFocus
              accessibilityLabel="Text to add"
            />

            <View style={styles.layerToggleRow} accessibilityRole="radiogroup">
              <Pressable
                style={[styles.layerToggleButton, draftLayer === 'background' && styles.layerToggleButtonActive]}
                onPress={() => setDraftLayer('background')}
                accessibilityRole="radio"
                accessibilityLabel="Background layer"
                accessibilityState={{ checked: draftLayer === 'background' }}
              >
                <Text
                  style={[styles.layerToggleLabel, draftLayer === 'background' && styles.layerToggleLabelActive]}
                >
                  Background
                </Text>
              </Pressable>
              <Pressable
                style={[styles.layerToggleButton, draftLayer === 'frame' && styles.layerToggleButtonActive]}
                onPress={() => setDraftLayer('frame')}
                accessibilityRole="radio"
                accessibilityLabel="Frame layer"
                accessibilityState={{ checked: draftLayer === 'frame' }}
              >
                <Text style={[styles.layerToggleLabel, draftLayer === 'frame' && styles.layerToggleLabelActive]}>
                  Frame
                </Text>
              </Pressable>
            </View>

            <View style={styles.modalActionsRow}>
              <Pressable
                style={styles.modalCancelButton}
                onPress={() => setTextModalVisible(false)}
                accessibilityRole="button"
                accessibilityLabel="Cancel"
              >
                <Text style={styles.modalCancelLabel}>Cancel</Text>
              </Pressable>
              <Pressable
                style={styles.modalAddButton}
                onPress={confirmAddText}
                accessibilityRole="button"
                accessibilityLabel="Add text"
              >
                <Text style={styles.modalAddLabel}>Add</Text>
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        visible={framePresetModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setFramePresetModalVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle} accessibilityRole="header">
              Frame Shape
            </Text>

            <View style={styles.framePresetList}>
              {FRAME_PRESETS.map((preset) => {
                const locked = preset.pro && !isPro;
                const isSelected = preset.id === framePresetId;
                return (
                  <Pressable
                    key={preset.id}
                    style={[styles.planCard, isSelected && styles.planCardActive]}
                    onPress={() => selectFramePreset(preset)}
                    accessibilityRole="button"
                    accessibilityLabel={`${preset.label}${locked ? ', requires Pro plan' : ''}${
                      isSelected ? ', selected' : ''
                    }`}
                    accessibilityState={{ selected: isSelected }}
                  >
                    <View style={styles.planCardHeader}>
                      <Text style={styles.planCardTitle}>{preset.label}</Text>
                      {locked && <Text style={styles.planCardTagline}>🔒 Pro</Text>}
                    </View>
                    {isSelected && (
                      <View style={styles.currentPlanBadge}>
                        <Text style={styles.currentPlanBadgeText}>Selected</Text>
                      </View>
                    )}
                  </Pressable>
                );
              })}
            </View>

            <View style={styles.modalActionsRow}>
              <Pressable
                style={styles.modalCancelButton}
                onPress={() => setFramePresetModalVisible(false)}
                accessibilityRole="button"
                accessibilityLabel="Close"
              >
                <Text style={styles.modalCancelLabel}>Close</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={pricingModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setPricingModalVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, styles.pricingModalCard]}>
            <Text style={styles.modalTitle} accessibilityRole="header">
              Pricing
            </Text>

            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.pricingScrollContent}>
              <View
                style={styles.planCard}
                accessible
                accessibilityLabel={`Free, $0, watermark on exports and ads${
                  entitlement === 'free' ? ', current plan' : ''
                }`}
              >
                <View style={styles.planCardHeader}>
                  <Text style={styles.planCardTitle}>Free</Text>
                  <Text style={styles.planCardPrice}>$0</Text>
                </View>
                <Text style={styles.planCardTagline}>Watermark on exports + ads</Text>
                {entitlement === 'free' && (
                  <View style={styles.currentPlanBadge}>
                    <Text style={styles.currentPlanBadgeText}>Current plan</Text>
                  </View>
                )}
              </View>

              {entitlement === 'free' && <AdBanner />}

              {PLANS.map((plan) => {
                const isCurrent = entitlement === plan.id;
                return (
                  <Pressable
                    key={plan.id}
                    style={[styles.planCard, isCurrent && styles.planCardActive]}
                    onPress={() => selectPlan(plan)}
                    disabled={isCurrent}
                    accessibilityRole="button"
                    accessibilityLabel={`${plan.title}, ${plan.price}, ${plan.tagline}. ${plan.features.join('. ')}. ${
                      isCurrent ? 'Current plan' : 'Select'
                    }`}
                    accessibilityState={{ disabled: isCurrent, selected: isCurrent }}
                  >
                    <View style={styles.planCardHeader}>
                      <Text style={styles.planCardTitle}>{plan.title}</Text>
                      <Text style={styles.planCardPrice}>{plan.price}</Text>
                    </View>
                    <Text style={styles.planCardTagline}>{plan.tagline}</Text>
                    {plan.features.map((feature) => (
                      <Text key={feature} style={styles.planCardFeature}>
                        • {feature}
                      </Text>
                    ))}
                    {isCurrent ? (
                      <View style={styles.currentPlanBadge}>
                        <Text style={styles.currentPlanBadgeText}>Current plan</Text>
                      </View>
                    ) : (
                      <View style={styles.planSelectButton}>
                        <Text style={styles.planSelectButtonText}>Select</Text>
                      </View>
                    )}
                  </Pressable>
                );
              })}
            </ScrollView>

            <View style={styles.modalActionsRow}>
              <Pressable
                style={styles.modalCancelButton}
                onPress={handleRestorePurchases}
                disabled={isRestoring}
                accessibilityRole="button"
                accessibilityLabel="Restore purchases"
                accessibilityState={{ disabled: isRestoring, busy: isRestoring }}
              >
                <Text style={styles.modalCancelLabel}>
                  {isRestoring ? 'Restoring…' : 'Restore Purchases'}
                </Text>
              </Pressable>
              {privacyOptionsRequired && (
                <Pressable
                  style={styles.modalCancelButton}
                  onPress={handleShowPrivacyOptions}
                  accessibilityRole="button"
                  accessibilityLabel="Privacy options"
                >
                  <Text style={styles.modalCancelLabel}>Privacy Options</Text>
                </Pressable>
              )}
              <Pressable
                style={styles.modalCancelButton}
                onPress={() => setPricingModalVisible(false)}
                accessibilityRole="button"
                accessibilityLabel="Close"
              >
                <Text style={styles.modalCancelLabel}>Close</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={purchaseModalVisible}
        transparent
        animationType="fade"
        onRequestClose={cancelPurchase}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle} accessibilityRole="header">
              Confirm purchase
            </Text>

            {pendingPlan && (
              <View
                style={styles.planCard}
                accessible
                accessibilityLabel={`${pendingPlan.title}, ${pendingPlan.price}, ${pendingPlan.tagline}`}
              >
                <View style={styles.planCardHeader}>
                  <Text style={styles.planCardTitle}>{pendingPlan.title}</Text>
                  <Text style={styles.planCardPrice}>{pendingPlan.price}</Text>
                </View>
                <Text style={styles.planCardTagline}>{pendingPlan.tagline}</Text>
              </View>
            )}

            <Text style={styles.purchaseDisclaimer}>
              {REVENUECAT_API_KEY.startsWith('YOUR_')
                ? "RevenueCat isn't connected yet — this simulates the purchase flow so the UI can be reviewed."
                : `This will charge your ${Platform.OS === 'ios' ? 'App Store' : 'Google Play'} account via RevenueCat.`}
            </Text>

            <View style={styles.modalActionsRow}>
              <Pressable
                style={styles.modalCancelButton}
                onPress={cancelPurchase}
                accessibilityRole="button"
                accessibilityLabel="Cancel"
              >
                <Text style={styles.modalCancelLabel}>Cancel</Text>
              </Pressable>
              <Pressable
                style={styles.modalAddButton}
                onPress={confirmPurchase}
                accessibilityRole="button"
                accessibilityLabel="Confirm purchase"
              >
                <Text style={styles.modalAddLabel}>Confirm Purchase</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={exportLimitModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setExportLimitModalVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle} accessibilityRole="header">
              Daily export limit reached
            </Text>
            <Text style={styles.purchaseDisclaimer}>
              Free plan exports are limited to {FREE_EXPORT_LIMIT} per 24 hours.
              {nextExportAvailableInMs > 0
                ? ` You can export again in ${formatDuration(nextExportAvailableInMs)}, or upgrade to Pro for unlimited exports.`
                : ' Upgrade to Pro for unlimited exports.'}
            </Text>

            <View style={styles.modalActionsRow}>
              <Pressable
                style={styles.modalCancelButton}
                onPress={() => setExportLimitModalVisible(false)}
                accessibilityRole="button"
                accessibilityLabel="OK"
              >
                <Text style={styles.modalCancelLabel}>OK</Text>
              </Pressable>
              <Pressable
                style={styles.modalAddButton}
                onPress={upgradeFromExportLimit}
                accessibilityRole="button"
                accessibilityLabel="Upgrade to Pro"
              >
                <Text style={styles.modalAddLabel}>Upgrade to Pro</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AppContent />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000',
  },
  frameWrapper: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'center',
    alignItems: 'center',
  },
  frame: {
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.9)',
    backgroundColor: '#000',
  },
  textCenterWrapper: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  textItem: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.35)',
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
  textItemLabel: {
    color: '#fff',
    fontSize: 20,
    fontWeight: '700',
    textShadowColor: 'rgba(0,0,0,0.6)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  textDeleteBadge: {
    marginLeft: 6,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: 'rgba(255,255,255,0.9)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  textDeleteBadgeLabel: {
    color: '#000',
    fontSize: 13,
    fontWeight: '700',
    lineHeight: 14,
  },
  pickerOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 32,
    gap: 16,
  },
  brandIcon: {
    width: 100,
    height: 100,
    marginBottom: 4,
  },
  title: {
    color: '#fff',
    fontSize: 24,
    fontWeight: '700',
  },
  subtitle: {
    color: '#ddd',
    fontSize: 14,
    textAlign: 'center',
    marginBottom: 8,
    maxWidth: SCREEN_WIDTH - 64,
  },
  pickButton: {
    backgroundColor: '#fff',
    paddingVertical: 12,
    paddingHorizontal: 24,
    borderRadius: 24,
    minWidth: 240,
    alignItems: 'center',
  },
  pickButtonText: {
    color: '#000',
    fontWeight: '600',
    fontSize: 15,
  },
  controls: {
    position: 'absolute',
    left: 0,
    right: 0,
    gap: 10,
  },
  controlsRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 12,
  },
  controlButton: {
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.6)',
    paddingVertical: 8,
    paddingHorizontal: 20,
    borderRadius: 20,
  },
  controlButtonText: {
    color: '#fff',
    fontWeight: '600',
  },
  exportButton: {
    backgroundColor: '#fff',
    paddingVertical: 10,
    paddingHorizontal: 24,
    borderRadius: 22,
  },
  exportButtonText: {
    color: '#000',
    fontWeight: '700',
    fontSize: 14,
  },
  confirmOverlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'space-between',
  },
  confirmTopBar: {
    paddingLeft: 16,
  },
  backButton: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.6)',
    paddingVertical: 8,
    paddingHorizontal: 18,
    borderRadius: 20,
  },
  backButtonText: {
    color: '#fff',
    fontWeight: '600',
  },
  confirmBottomBar: {
    alignItems: 'center',
    gap: 10,
  },
  confirmStatusText: {
    color: '#fff',
    fontWeight: '600',
    fontSize: 13,
    backgroundColor: 'rgba(0,0,0,0.5)',
    paddingVertical: 4,
    paddingHorizontal: 12,
    borderRadius: 12,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 32,
  },
  modalCard: {
    width: '100%',
    backgroundColor: '#1c1c1e',
    borderRadius: 16,
    padding: 20,
    gap: 14,
  },
  modalTitle: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '700',
  },
  modalInput: {
    backgroundColor: '#2c2c2e',
    color: '#fff',
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
    fontSize: 16,
  },
  layerToggleRow: {
    flexDirection: 'row',
    gap: 10,
  },
  framePresetList: {
    gap: 10,
  },
  layerToggleButton: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.3)',
    alignItems: 'center',
  },
  layerToggleButtonActive: {
    backgroundColor: '#fff',
    borderColor: '#fff',
  },
  layerToggleLabel: {
    color: '#fff',
    fontWeight: '600',
  },
  layerToggleLabelActive: {
    color: '#000',
  },
  modalActionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 12,
    marginTop: 4,
  },
  modalCancelButton: {
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  modalCancelLabel: {
    color: '#aaa',
    fontWeight: '600',
  },
  modalAddButton: {
    backgroundColor: '#fff',
    paddingVertical: 10,
    paddingHorizontal: 20,
    borderRadius: 10,
  },
  modalAddLabel: {
    color: '#000',
    fontWeight: '700',
  },
  upgradeBadgeWrapper: {
    position: 'absolute',
    right: 16,
  },
  upgradeBadge: {
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.6)',
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderRadius: 16,
  },
  upgradeBadgeText: {
    color: '#fff',
    fontWeight: '700',
    fontSize: 13,
  },
  pricingModalCard: {
    maxHeight: SCREEN_HEIGHT * 0.78,
  },
  pricingScrollContent: {
    gap: 12,
    paddingBottom: 4,
  },
  planCard: {
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    borderRadius: 12,
    padding: 14,
    gap: 4,
  },
  planCardActive: {
    borderColor: '#fff',
  },
  planCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  planCardTitle: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  planCardPrice: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  planCardTagline: {
    color: '#aaa',
    fontSize: 13,
  },
  planCardFeature: {
    color: '#ccc',
    fontSize: 13,
    marginTop: 2,
  },
  currentPlanBadge: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(255,255,255,0.15)',
    borderRadius: 8,
    paddingVertical: 4,
    paddingHorizontal: 10,
    marginTop: 6,
  },
  currentPlanBadgeText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '600',
  },
  planSelectButton: {
    alignSelf: 'flex-start',
    backgroundColor: '#fff',
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 14,
    marginTop: 6,
  },
  planSelectButtonText: {
    color: '#000',
    fontSize: 13,
    fontWeight: '700',
  },
  purchaseDisclaimer: {
    color: '#999',
    fontSize: 12,
    lineHeight: 17,
  },
  adBanner: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
