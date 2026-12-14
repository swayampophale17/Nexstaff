// Build-time licensing settings: the ONE place to change them (then rebuild / release).
// Per-client trial lengths and license periods are not set here: they are chosen per license in the License Manager.

/**
 * Length of the automatic trial that starts when NexStaff runs with no license file. 0 = DISABLED (the client edition): an install
 * with no license shows only the activation screen. Trials are given as trial licenses from the License Manager.
 * Set a number > 0 to re-enable the automatic trial.
 */
export const DEFAULT_TRIAL_DAYS = 0;
/** The renewal banner of a subscription starts this many days before its end date. */
export const WARN_DAYS = 30;
/** Same for a trial license (issued per prospect from the License Manager): shorter, because trials are short. */
export const TRIAL_WARN_DAYS = 3;
