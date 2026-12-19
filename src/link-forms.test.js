// The dashboard's Provider links form offers exactly the providers and kinds the API accepts: a
// kind the adapter does not declare is refused with invalid_link (src/api/links.js).
import { describe, it, expect } from 'vitest';
import { LINK_FORMS } from '../frontend/js/link-forms.js';
import { LINK_ADAPTERS } from './providers/links/index.js';

describe('Provider links form', () => {
  it('offers every link provider the API has, and no other', () => {
    expect(Object.keys(LINK_FORMS).sort()).toEqual(Object.keys(LINK_ADAPTERS).sort());
  });

  it.each(Object.keys(LINK_ADAPTERS))('offers the kinds the %s adapter accepts', provider => {
    expect(LINK_FORMS[provider].kinds).toEqual(LINK_ADAPTERS[provider].kinds);
  });

  it.each(Object.keys(LINK_ADAPTERS))('asks for a secret exactly when the %s adapter keeps one', provider => {
    expect(Boolean(LINK_FORMS[provider].secret)).toBe(Boolean(LINK_ADAPTERS[provider].secret));
  });
});
