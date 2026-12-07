import { planningEnabled } from "@/lib/capacity/access";
import { deliveryEnabled } from "@/lib/delivery/access";
import { HIDDEN_FEATURES_SETTING_KEY, sanitizeHidden } from "@/lib/features";
import { prismEnabled } from "@/lib/prism/flags";
import { qualityEnabled } from "@/lib/quality/access";
import { getSetting } from "@/lib/settings";

/**
 * The feature ids that are hidden from the menus and the pages for everyone but administrators: the ones an administrator hid in Settings, plus the
 * pages whose phase switch is still off (planning, delivery, quality and PRISM are dark until switched on). One place, used by both application shells
 * (the performance shell and the PRISM shell), so the two menus can never disagree about what exists.
 */
export async function hiddenFeatureIds(): Promise<string[]> {
  const [hiddenRaw, capacityOn, forecastOn, risksOn, deliveryMetricsOn, deliveryReliabilityOn, qualityMetricsOn, qualityReleaseOn, prismOn] = await Promise.all([
    getSetting(HIDDEN_FEATURES_SETTING_KEY),
    planningEnabled("capacity"),
    planningEnabled("forecast"),
    planningEnabled("risks"),
    deliveryEnabled("metrics"),
    deliveryEnabled("reliability"),
    qualityEnabled("metrics"),
    qualityEnabled("release"),
    prismEnabled(),
  ]);
  return [...new Set([
    ...sanitizeHidden(hiddenRaw),
    ...(capacityOn ? [] : ["capacity"]), ...(forecastOn ? [] : ["forecast"]), ...(risksOn ? [] : ["risks"]),
    ...(deliveryMetricsOn ? [] : ["delivery-overview", "dora", "pr-flow", "ci-health"]),
    ...(deliveryReliabilityOn ? [] : ["delivery-reliability"]),
    ...(qualityMetricsOn ? [] : ["quality-overview", "test-coverage", "defect-intelligence"]),
    ...(qualityReleaseOn ? [] : ["release-quality"]),
    ...(prismOn ? [] : ["prism-home"]), // prism-settings stays: it is where an administrator switches PRISM on
  ])];
}
