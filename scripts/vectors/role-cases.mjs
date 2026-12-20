// Hand-written role cases (spec/roles.md): `role:<id>` in resources covers the devices holding the
// role. The verifier resolves roles into context.roles before evaluating.
const W = ['portal:login:request'];
const ROLE = 'role_PORTALTEAM01'; const ROLE2 = 'role_PORTALTEAM02';
const dk = c => `dk_${c.repeat(43)}`;
const [LAPTOP, PHONE, OTHER] = ['L', 'P', 'O'].map(dk);
const role = (members, max_members = 3, ver = 1) => ({ max_members, members, ver });
const ctx = (device, roles) => ({ now: 1795000000, action: W[0], ...(device ? { resource: device } : {}), ...(roles ? { roles } : {}) });
const on = (...resources) => [{ actions: W, resources }];
const no = (...extra) => [['resource_not_granted', ...extra]];

export const roleCases = [
  ['role: a device holding the role', on(`role:${ROLE}`), ctx(`device:${LAPTOP}`, { [ROLE]: role([PHONE, LAPTOP]) }), true, 0, [[]]],
  ['role: a device not holding the role', on(`role:${ROLE}`), ctx(`device:${OTHER}`, { [ROLE]: role([PHONE, LAPTOP]) }), false, null, no()],
  ['role: nobody holds it', on(`role:${ROLE}`), ctx(`device:${LAPTOP}`, { [ROLE]: role([], 1) }), false, null, no()],
  ['role: not resolved by the verifier', on(`role:${ROLE}`), ctx(`device:${LAPTOP}`), false, null, no(`role_unavailable:${ROLE}`)],
  ['role: marked unavailable', on(`role:${ROLE}`), ctx(`device:${LAPTOP}`, { [ROLE]: 'unavailable' }), false, null, no(`role_unavailable:${ROLE}`)],
  ['role: a copy with more members than it allows is unavailable', on(`role:${ROLE}`), ctx(`device:${LAPTOP}`, { [ROLE]: role([LAPTOP, PHONE], 1) }), false, null, no(`role_unavailable:${ROLE}`)],
  ['role: a copy naming a device twice is unavailable', on(`role:${ROLE}`), ctx(`device:${LAPTOP}`, { [ROLE]: role([LAPTOP, LAPTOP]) }), false, null, no(`role_unavailable:${ROLE}`)],
  ['role: a copy with a bad member is unavailable', on(`role:${ROLE}`), ctx(`device:${LAPTOP}`, { [ROLE]: role([LAPTOP, 'laptop']) }), false, null, no(`role_unavailable:${ROLE}`)],
  ['role: a copy without max_members is unavailable', on(`role:${ROLE}`), ctx(`device:${LAPTOP}`, { [ROLE]: { members: [LAPTOP], ver: 1 } }), false, null, no(`role_unavailable:${ROLE}`)],
  ['role: a second role covers the device', on(`role:${ROLE}`, `role:${ROLE2}`), ctx(`device:${LAPTOP}`, { [ROLE]: role([PHONE]), [ROLE2]: role([LAPTOP]) }), true, 0, [[]]],
  ['role: one role misses and the other is unavailable', on(`role:${ROLE}`, `role:${ROLE2}`), ctx(`device:${LAPTOP}`, { [ROLE]: role([PHONE]) }), false, null, no(`role_unavailable:${ROLE2}`)],
  ['role: a device named beside an unavailable role', on(`role:${ROLE}`, `device:${LAPTOP}`), ctx(`device:${LAPTOP}`), true, 0, [[]]],
  ['role: the role itself, as a resource, needs no members', on(`role:${ROLE}`), ctx(`role:${ROLE}`), true, 0, [[]]],
  ['role: a member without the device: prefix is another resource', on(`role:${ROLE}`), ctx(LAPTOP, { [ROLE]: role([LAPTOP]) }), false, null, no()],
  ['role: a resource that is no device asks nothing of the role', on(`role:${ROLE}`), ctx('doc-1'), false, null, no()],
  ['role: no resource', on(`role:${ROLE}`), ctx(null, { [ROLE]: role([LAPTOP]) }), false, null, no()],
  ['role: a name that is not a role id covers only itself', on('role:admins'), ctx(`device:${LAPTOP}`), false, null, no()]
];
