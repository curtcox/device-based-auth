/**
 * "Report a problem" from the terminal: print exactly what would be sent, ask, then send. Without a
 * person at the terminal it does nothing. Everything goes to stderr, since stdout may be going
 * into a file or another program.
 */
import { createInterface } from 'node:readline/promises';

const yes = answer => /^y(es)?$/i.test(answer.trim());

/** A terminal with a person at it, or null: a script, an agent or a CI job is never asked. */
export function terminal({ input = process.stdin, output = process.stderr, env = process.env } = {}) {
  if (!input.isTTY || !output.isTTY || env.CI) return null;
  return {
    say: text => output.write(`${text}\n`),
    async ask(question) {
      const lines = createInterface({ input, output });
      try { return await lines.question(question); } finally { lines.close(); }
    }
  };
}

/** Where this server's reports go. It is asked, not SubEtha. */
async function serverSettings(origin, fetch) {
  const response = await fetch(new URL('/api/public/config', origin), { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  return response.ok ? (await response.json()).problem_reports : null;
}

/** Shows the report and asks; resolves with its number, or null when the person says no. */
async function showAndSend({ recorder, io, host, days }) {
  const built = recorder.reporter.build(await io.ask('What went wrong? (optional) '));
  io.say(built.text);
  io.say(`\nNothing has been sent yet. This is exactly what would be sent. Only the people who run ${host}, and the software and AI agents they authorize, can read it, and it is deleted after ${days} days.`);
  if (!yes(await io.ask('Send it? [y/N] '))) { io.say('Not sent.'); return null; }
  const { id } = await recorder.reporter.send(built);
  io.say(`Sent. The report number is ${id}. Quote it if you ask about this, or to have it deleted.`);
  return id;
}

/** `offer` asks first, after a failure, and says nothing when this server takes no reports. */
export async function reportProblem({ recorder, origin, io, fetch, offer = false }) {
  if (!io) return null;
  const host = new URL(origin).host;
  try {
    const settings = await serverSettings(origin, fetch).catch(error => { if (offer) return null; throw error; });
    if (!recorder.configure(settings)) {
      if (!offer) io.say(`${host} takes no problem reports.`);
      return null;
    }
    if (offer && !yes(await io.ask('Report this problem? You\'ll see what is sent first. [y/N] '))) return null;
    return await showAndSend({ recorder, io, host, days: settings.days });
  } catch (error) {
    // A failure to report never hides the failure it is about.
    io.say(`The report wasn't sent: ${error.message}`);
    return null;
  }
}
