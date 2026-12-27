/** The word code of an identity gate (spec/identity-checks.md): shown to the one who asks, who says it to the people the account's owner chose. */
import { h } from './html.js';

/** What to do with the words of a waiting request, or null where it has none. */
export const wordsNote = request => request?.words ? h('div', { class: 'word-note' },
  h('p', {}, 'The people who confirm that it is you will ask for these four words: ', h('strong', { class: 'word-code' }, request.words.join(' ')), '.'),
  h('p', { class: 'small muted' }, 'Meet one of them, or ask them to call you on a number they already have, and say the words. Do not send them in a message.')) : null;
