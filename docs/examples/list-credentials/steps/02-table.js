export async function run(ctx) {
  const rows = ctx.state.list.items.map(c => ({ cid: c.cid, device: c.device?.name, audiences: (c.aud || []).join(' '), state: c.state }));
  ctx.show('table', rows);
  ctx.log(`${rows.length} active credential(s)`);
}
