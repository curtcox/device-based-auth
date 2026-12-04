// why: The app polls with its poll token until the owner decides; the credential arrives in the poll answer.
export async function run(ctx) {
  const response = await ctx.fetch(ctx.state.started.poll_url);
  const poll = await response.json();
  ctx.log(`status: ${poll.status}. Nothing is stored or charged unless the owner approves; unanswered, the request expires.`);
}
