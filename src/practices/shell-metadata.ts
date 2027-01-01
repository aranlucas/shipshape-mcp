import { moduleQuery } from "./module-query";

// Literal, non-executable data positions only. Do not accept a program just
// because its name starts like a metadata utility (find -exec, git aliases,
// eval, etc.). Each recognized form consumes its closing delimiter.
const ARGUMENT =
  /^(?:(?:export )?[A-Za-z_]\w*=|node |(?:(?:if )?(?:test|\[\[?)|printf|echo|cp|mkdir) [^\r\n]*|cf d1 raw [\w-]+(?: [\w./-]+)* --sql |(?:[A-Za-z_]\w*=[\w./"$-]+ )*pnpm dlx [\w@./-]+ --server-url )$/u;

const METADATA = [
  /^\$\((?:uname -[ms]|date \+%s|(?:node|pnpm|npm|bun) --version|command -v [\w.-]+)\)/u,
  /^\$\((?:git rev-parse (?:HEAD(?:\^[1-9])?|"\$\w+\^\{commit\}")|gh api "[\w/$.-]+" --jq length)\)/u,
  /^\$\((?:(?:dirname|basename) "\$[A-Za-z_]\w*"|mktemp -d "\$[A-Za-z_]\w*\/[\w.-]+")\)/u,
  /^\$\((?:cat [\w./-]+|tr -d '\[:space:\]' <[\w./-]+|unzip -p "\$\w+" [\w./-]+)\)/u,
  /^\$\(sha256sum "[\w/$.-]+" \| cut -d ' ' -f [1-9]\)/u,
  /^\$\(portless get [\w.-]+(?: --no-worktree)?\)/u,
  /^\$\(php -r 'echo PHP_VERSION;'\)/u,
  /^\$\(dpkg-query -W -f='\$\{[\w:-]+\}' [\w.-]+(?: 2>\/dev\/null)?\)/u,
  /^\$\(jq (?:-r '[\w."-]+' [\w./-]+|-n --argjson \w+ "\$\w+" '\$\w+ \| length')\)/u,
  /^\$\(openssl genpkey -algorithm \w+(?: -pkeyopt [\w:]+)*(?: 2>\/dev\/null)?\)/u,
  /^\$\(\(\$\(date \+%s\) [+-] \d+\)\)/u,
  /^\$\(find "[\w/$.-]+" -mindepth 1 -maxdepth 1 -type d \| sort -V \| tail -n 1\)/u,
];

function moduleLength(query: string): number {
  const match =
    /^\$\(node -p '([^'\r\n]+)'\)/u.exec(query) ??
    /^\$\(dirname "\$\(node -p '([^'\r\n]+)'\)"\)/u.exec(query);

  return match && moduleQuery(match[1]) ? match[0].length : 0;
}

// This is used only for data arguments inside double quotes. Reads and
// look-behind are bounded even on long generated scripts.
export function metadataLength(
  source: string,
  start: number,
  quote: number,
  offset: number,
): number {
  if (quote - start > 512 || !ARGUMENT.test(source.slice(start, quote).trimStart())) {
    return 0;
  }

  const query = source.slice(offset, offset + 512);

  for (const form of METADATA) {
    const match = form.exec(query);

    if (match) {
      return match[0].length;
    }
  }

  // A local shell function is visible to the same command scan. Only accept
  // its no-argument form, after a complete definition in the current script.
  const call = /^\$\(([a-zA-Z_]\w*)\)/u.exec(query);
  const prior = source.slice(Math.max(0, start - 2048), start);

  if (
    call &&
    call[1] !== "wrangler" &&
    [...prior.matchAll(/^(\w+)\(\) \{\n[^{}\n]+\n\}$/gmu)].some(([, name]) => name === call[1])
  ) {
    return call[0].length;
  }

  // Android's selected build-tools directory is data, and its final executable
  // must be an explicitly selected apksigner, never an arbitrary variable.
  const certificate =
    /^\$\("\$([A-Za-z_]\w*)" verify --print-certs "\$\w+" \| grep 'certificate SHA-256 digest' \| awk '\{print \$NF\}' \| sort -u\)/u.exec(
      query,
    );

  if (certificate) {
    const assignments = [...prior.matchAll(/^(\w+)=(.*)$/gmu)].filter(
      ([, name]) => name === certificate[1],
    );

    if (
      assignments.length === 1 &&
      /^"\$\(find "[\w/$.-]+" -mindepth 1 -maxdepth 1 -type d \| sort -V \| tail -n 1\)\/apksigner"$/u.test(
        assignments[0][2],
      )
    ) {
      return certificate[0].length;
    }
  }

  return moduleLength(query);
}
