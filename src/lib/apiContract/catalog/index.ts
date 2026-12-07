import type { ApiArea, EndpointDoc } from "../types";
import { ACCOUNT_AREAS } from "./account";
import { DELIVERY_QUALITY_AREAS } from "./deliveryQuality";
import { PERFORMANCE_AREAS } from "./performance";
import { PLANNING_AREAS } from "./planning";
import { PRISM_QA_AREAS } from "./prismQa";
import { SETTINGS_AREAS } from "./settings";

/** Every documented area, in the order the page shows them. */
export const API_AREAS: readonly ApiArea[] = [
  ...PERFORMANCE_AREAS,
  ...PLANNING_AREAS,
  ...DELIVERY_QUALITY_AREAS,
  ...PRISM_QA_AREAS,
  ...SETTINGS_AREAS,
  ...ACCOUNT_AREAS,
];

export const ALL_ENDPOINTS: readonly EndpointDoc[] = API_AREAS.flatMap((a) => a.endpoints);
