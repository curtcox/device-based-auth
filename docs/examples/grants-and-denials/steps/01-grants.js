// why: The grants exactly as they are signed into the credential: the approval screen showed them in plain words.
export async function run(ctx) {
  ctx.show('json', ctx.dba.payload.grants);
}
