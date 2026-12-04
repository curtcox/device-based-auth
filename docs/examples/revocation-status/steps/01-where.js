// why: The status claim names a published list and a bit index; verifiers fetch the list and read that bit.
export async function run(ctx) {
  const { uri, idx } = ctx.dba.payload.status.status_list;
  ctx.log(`Revocation bit: ${Number.isSafeInteger(idx) ? 'index in status.status_list.idx' : 'missing'} of the list at ${uri}`);
  ctx.log('Past its exp the credential stops working whether revoked or not, so lists only need to cover credentials that have not yet expired.');
}
