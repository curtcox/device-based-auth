/* global DBA */
/**
 * Notify a Subetha topic from an authorized Apps Script execution (not a Sheets custom function).
 * Add packages/apps-script as library DBA; see its README for the policy and manifest setup.
 * @param {string} policy A google workload policy pinned to this script and effective user.
 * @param {string} topic A topic granted by that policy, for example @alice/builds.
 * @param {string} message The notification text.
 * @return {Object} Subetha's publish receipt.
 */
// eslint-disable-next-line no-unused-vars -- Callable from the Apps Script editor or a trigger.
function notifyFromScript(policy, topic, message) {
  const response = DBA.fetch(`https://subetha.us/${topic}`, {
    dba: { policy }, method: 'post', contentType: 'text/plain', payload: message
  });
  return JSON.parse(response.getContentText());
}
