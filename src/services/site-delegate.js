/**
 * The one other account that may act for a site (done/site_delegate.md): ask for its online
 * decisions, bind circles, send its events and hold keys limited to it, each paid by that account.
 * Everything else about the site stays with its owner.
 */
export const mayActFor = (audience, account, now = Date.now()) => Boolean(audience && account)
  && (audience.owner === account || (audience.delegate?.account === account && audience.delegate.since <= now));
