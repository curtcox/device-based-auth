// why: Each response above is in ctx.state under its cell's name; change the columns to see other fields.
export async function run(ctx) {
  ctx.show('table', ctx.state.devices.items.map(device => ({ device: device.id, name: device.name, key: device.key_protection, credentials: device.credentials.map(c => `${c.cid} (${c.state})`).join(', ') })));
  const credential = ctx.state.credential;
  ctx.log(`Credential ${credential.cid} version ${credential.version} for ${credential.aud.join(', ')}, from ${credential.source}, lasts ${credential.lifetime / 86400} days between renewals`);
  for (const line of credential.descriptions) ctx.log(`- ${line}`);
  ctx.show('table', credential.events.map(event => ({ event: event.type, version: event.jti.split('.').pop(), source: event.source || '' })));
  ctx.log(`${ctx.state.decisions.items.length} online decisions so far: sites that verify offline never ask.`);
}
