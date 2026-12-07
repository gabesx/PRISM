/**
 * The highest delivery step whose settings are enforced by shipped code (4.1 = phase 4a, 4.4 = phases 4d and 4e, 5 = registration: approval mode with the pending/rejected states enforced by `lib/registration.ts` and `getCurrentUser`; the sign-in method toggles, with their lockout and verification guards in place). A setting is writable only once
 * the step that enforces it has landed (see authConfig.ts), so nothing can be switched on that nothing yet honours. In
 * particular no Google, password-method or domain setting becomes writable before its own step. Bump this in the same change
 * that ships the enforcement. Nothing at run time can change it; tests that need a later step mock this module.
 */
export const ENFORCED_PHASE = 5;
