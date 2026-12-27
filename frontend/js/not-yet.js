/** Notes in the docs that a feature is not turned on yet, each naming its flag: `<p data-until="github_app">`. */

/** Hide the notes whose feature this server has turned on. They stay when it cannot say. */
export async function hideNotesOfWhatIsOn() {
  const notes = [...document.querySelectorAll('[data-until]')];
  if (!notes.length) return;
  const response = await fetch('/api/v1/providers').catch(() => null);
  if (!response?.ok) return;
  const on = new Set((await response.json()).flags.filter(flag => flag.enabled).map(flag => flag.id));
  for (const note of notes) note.hidden = on.has(note.dataset.until);
}
