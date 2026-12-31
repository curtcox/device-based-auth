// @vitest-environment jsdom
// Reading a pairing code by camera or by hand, the new key's request, and what a new device is called.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closePage, fakeDevice, openPage, press, shown } from '../../test-utils/page.js';

afterEach(closePage);

const link = kind => `https://devicebasedauth.org/pair.html#${kind}-K7QM-2X9D`;

it.each([
  [link('add'), { kind: 'add', code: 'K7QM-2X9D' }], ['#join-k7qm-2x9d', { kind: 'join', code: 'K7QM-2X9D' }],
  ['k7qm2x9d', { kind: null, code: 'K7QM-2X9D' }], [' K7QM 2X9D ', { kind: null, code: 'K7QM-2X9D' }],
  ['https://devicebasedauth.org.evil.example/pair.html#add-K7QM-2X9D', null], ['http://devicebasedauth.org/pair.html#add-K7QM-2X9D', null],
  ['#remove-K7QM-2X9D', null], ['#add-K7QM-2X9D-1', null], ['K7QM-2X9', null], ['', null], [null, null]
])('reads %s', async (text, pairing) => {
  openPage({ at: '/pair.html' });
  const { readPairing } = await import('./pair-scan.js');
  expect(readPairing(text)).toEqual(pairing);
});

describe('the camera', () => {
  /** A camera that sees `sees.text`, and gives its picture when `allow` says so. */
  async function start({ allow = async () => {}, kinds = ['add', 'join'] } = {}) {
    const track = { stop: vi.fn() }; const sees = { text: null };
    const getUserMedia = vi.fn(async () => { await allow(); return { getTracks: () => [track] }; });
    openPage({ at: '/pair.html', navigator: { mediaDevices: { getUserMedia } } });
    vi.stubGlobal('BarcodeDetector', class { static getSupportedFormats = async () => ['qr_code']; detect = async () => (sees.text ? [{ rawValue: sees.text }] : []); });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => {});
    const { cameraView } = await import('./pair-scan.js');
    const onCode = vi.fn(); const onStop = vi.fn();
    shown('#pair-root').replaceChildren(cameraView({ kinds, onCode, onStop }));
    await vi.advanceTimersByTimeAsync(0);
    return { track, sees, onCode, onStop, getUserMedia, said: () => shown('#pair-camera-said').textContent };
  }
  const look = () => vi.advanceTimersByTimeAsync(200);

  it('takes the right kind of code once, and turns itself off', async () => {
    const { track, sees, onCode, said } = await start();
    sees.text = 'https://example.com'; await look();
    expect(said()).toContain('different QR code');
    sees.text = 'https://staging.example/pair.html#add-K7QM-2X9D'; await look();
    expect(said()).toContain('That code is from staging.example');
    expect(onCode).not.toHaveBeenCalled();
    sees.text = link('add'); await look(); await look();
    expect(onCode.mock.calls).toEqual([['K7QM-2X9D', 'add']]);
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('says which kind it took, or that neither device is signed in', async () => {
    const signedIn = await start();
    signedIn.sees.text = link('join'); await look();
    expect(signedIn.onCode.mock.calls).toEqual([['K7QM-2X9D', 'join']]);
    const fresh = await start({ kinds: ['join'] });
    fresh.sees.text = link('add'); await look();
    expect(fresh.said()).toContain('That device is not signed in either');
    expect(fresh.onCode).not.toHaveBeenCalled();
  });

  it('turns itself off when stopped, and when the page moves on', async () => {
    const stopped = await start();
    press('button');
    expect(stopped.onStop).toHaveBeenCalledOnce();
    expect(stopped.track.stop).toHaveBeenCalled();
    const left = await start();
    shown('#pair-root').replaceChildren();
    await look();
    expect(left.track.stop).toHaveBeenCalled();
  });

  it('turns off a camera that was allowed only after it was stopped', async () => {
    let allow;
    const { track, onCode } = await start({ allow: () => new Promise(resolve => { allow = resolve; }) });
    press('button');
    allow(); await look();
    expect(track.stop).toHaveBeenCalled();
    expect(onCode).not.toHaveBeenCalled();
  });

  it('says what to do when it may not be used', async () => {
    const { said } = await start({ allow: async () => { throw Object.assign(new Error('x'), { name: 'NotAllowedError' }); } });
    expect(said()).toContain('may not use the camera');
    expect(shown('#pair-camera').hidden).toBe(true);
  });
});

it('asks for the one account the page is for, so no other device can add this browser', async () => {
  const pairing = fakeDevice({ enrollmentRequest: vi.fn(async () => 'r') });
  openPage({ at: '/approve.html', devices: { pairing }, answers: { 'POST /api/v1/pairings': { code: 'AAAA-1111', url: 'https://devicebasedauth.org/pair.html', interval: 2 } } });
  const [{ expectAccount }, { joinAccount }] = await Promise.all([import('./auth.js'), import('./pair-new.js')]);
  expectAccount('acct_b');
  await joinAccount(shown('#main'), { onSignedIn: () => {} });
  await vi.waitFor(() => expect(pairing.enrollmentRequest).toHaveBeenCalledWith({ device: { name: 'Mac (Chrome)' }, account: 'acct_b' }));
});

describe('a new device’s name', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) Version/27.0 Mobile Safari/604.1';
  it.each([
    [{ userAgent: IPHONE }, 'iPhone (Safari)'], [{ userAgent: 'Mozilla/5.0 (Macintosh) Version/27 Safari/605', maxTouchPoints: 5 }, 'iPad (Safari)'],
    [{ userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/140 Safari/537 Edg/140' }, 'Windows (Edge)'], [{ userAgent: 'Mozilla/5.0 (Linux; Android 16) Chrome/140 Safari/537' }, 'Android (Chrome)'], [{ userAgent: 'curl/8' }, 'Device (browser)']
  ])('is told from the browser: %o', async (navigator, name) => {
    openPage({ navigator });
    expect((await import('./device-name.js')).deviceName()).toBe(name);
  });

  it('is the installed app when it is one, and is numbered when taken', async () => {
    openPage({ navigator: { userAgent: IPHONE } });
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const { deviceName, distinctName } = await import('./device-name.js');
    expect(deviceName()).toBe('iPhone (installed app)');
    expect(distinctName('A', ['A', 'A 2', 'B'])).toBe('A 3');
    expect(distinctName('C', ['A'])).toBe('C');
  });
});
