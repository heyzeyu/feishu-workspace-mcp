import { ensure, run, parse, profileArgs, redact, Problem } from "../mcp/runtime.mjs";
import { entries } from "../mcp/catalog.mjs";
import { guardValue } from "../mcp/commands.mjs";
import { isolatedRead, options, print, route, splitCommand } from "./read-args.mjs";

const controlled = /^(?:file|output(?:-.+)?|overwrite|path|body-file|image|attach|audio|video|download-resources|password|from-clipboard|include-values|allow-sensitive|jq|yes|debug|stdin)$/u;
export function canRead(item) {
  return item?.mode === "mcp" && item.effect === "read" && item.risk === "read" &&
    !["apps", "application"].includes(item.domain) &&
    !/download|export|screenshot|media-preview|^drive \+(?:cover|preview)$|^mail \+lint-html$|^markdown \+diff$/u.test(item.name);
}

export function plan(argv) {
  const { words, command, rest, help } = splitCommand(argv);
  if (help) return { argv, reference: true };
  if (words[0] === "schema" && words.length > 1 && !rest.length) return { argv, reference: true };
  const item = entries.get(command);
  if (!canRead(item)) route();
  const { flags, values } = options(rest, key => {
    if (key === "profile") return "string";
    if (controlled.test(key) || !Object.hasOwn(item.flags, key)) return;
    return item.flags[key].kind;
  });
  if (!item.identities.includes(values.as)) route("Choose the supported --as user or --as bot explicitly. Do not switch identity on errors.");
  profileArgs(values.profile);
  guardValue(values);
  if (values.concise === "true" && (values.format || values.json === "true")) route("Use --concise on its own, without --format or --json.");
  if (values["page-all"] === "true" && !values["page-limit"]) {
    if (!item.flags["page-limit"]) route();
    flags.push("--page-limit=10");
  }
  return { argv: [...words, ...flags], reference: false };
}

export async function read(argv) {
  const spec = plan(argv);
  await ensure();
  const { stdout } = await isolatedRead(cwd => run(spec.argv, { cwd }));
  if (!stdout && !spec.reference) throw new Problem("EMPTY_RESPONSE", "No response. Check the CLI and requested scope.");
  const value = parse(stdout);
  if (value?.ok === false) throw new Problem("CLI_ERROR", "Read failed", { detail: redact(value.error) });
  print(redact(value));
}
