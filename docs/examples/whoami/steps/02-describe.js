// why: An HTTP cell saves its response under its name, so ctx.state.whoami is the answer above.
export async function run(ctx) {
  const me = ctx.state.whoami;
  ctx.log(`Device ${me.device_id} of account ${me.account}, credential ${me.cid}`);
  ctx.log(`Valid for: ${me.aud.join(', ')}`);
  for (const line of me.descriptions) ctx.log(`- ${line}`);
  ctx.show('json', me.grants);
}
