/**
 * How a page's own code puts the offer to report a problem beside an error, and adds facts to a
 * report. problem-reports.js hands in its side; on a page without it nothing is shown or kept, and
 * on a server that takes no reports nothing is shown.
 */
let reports = null;

/** @param {{ note: (what: string, facts: object) => void, beside: (error: object | null) => HTMLElement | null }} given */
export function connectReports(given) { reports = given; }

/** Keeps facts for a report: fixed names and numbers of ours, never an app's, a site's or a person's words. */
export function noteForReport(what, facts) { reports?.note(what, facts); }

/** `shown`, a notice, with the offer inside it; without one when `error` is an answer rather than something that broke. */
export function reportable(shown, error = null) {
  const offer = reports?.beside(error);
  if (offer) shown.append(offer);
  return shown;
}
