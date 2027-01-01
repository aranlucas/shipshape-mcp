type Scripts = Readonly<Record<string, string>>;

const SCRIPT = /^(?:(?:npm|pnpm|bun|yarn) run|pnpm|yarn|bun) ([\w][\w:.-]*)$/u;
const TOOL = /^(?:vite build|tsc|oxlint|oxfmt --check|knip)(?: [\w./:=,@%-]+)*$/u;

function scriptValue(scripts: Scripts, name: string): string | undefined {
  return Object.hasOwn(scripts, name)
    ? scripts[name].trim().replaceAll(/[ \t]+/gu, " ")
    : undefined;
}

// A script called "build" could itself start a web server. Check its actual
// commands, including chained steps, before treating it as preparation.
function prepares(command: string, scripts: Scripts, workspaceBuild?: () => boolean): boolean {
  const name = SCRIPT.exec(command)?.[1];
  const body = name && scriptValue(scripts, name);

  if (
    !body ||
    !/^(?:(?:npm|pnpm|bun|yarn) run |pnpm (?:lint|typecheck|build|format:check|cf-typegen|[\w-]+:build)(?::[\w.-]+)*$)/u.test(
      command,
    )
  ) {
    return false;
  }

  return body === "pnpm -r build" ? workspaceBuild?.() === true : finitePreparation(body);
}

export function finitePreparation(body: string): boolean {
  const tools = body.split("&&", 9);

  return (
    tools.length <= 8 &&
    tools.every((part) => {
      const tool = part.trim();

      return (
        tool === "cf workers types" ||
        /^cp [\w./-]+ [\w./-]+$/u.test(tool) ||
        /^cn build --content "[\w{}/.,*-]+" -o [\w./-]+(?: -q)?$/u.test(tool) ||
        (TOOL.test(tool) && !/(?:^| )(?:--watch|-w)(?:[ =]|$)/u.test(tool))
      );
    })
  );
}

interface ScriptOptions {
  unwrap?: (command: string) => string;
  setup?: (command: string) => boolean;
  workspaceBuild?: () => boolean;
  name?: string;
}

/** Follow one terminal command per script. Never expand an arbitrary shell graph. */
export function packageScriptTarget(
  entry: "dev" | "test",
  scripts: Scripts,
  options: ScriptOptions = {},
): string | undefined {
  const visited = new Set<string>();
  let name: string = options.name ?? entry;

  while (!visited.has(name) && visited.size <= 8) {
    visited.add(name);
    const source = scriptValue(scripts, name);

    if (!source || /[\r\n]/u.test(source)) {
      return undefined;
    }

    const steps = source.split("&&", 10);
    const last = steps.pop()?.trim();

    if (
      !last ||
      steps.length > 8 ||
      !steps.every(
        (part) =>
          prepares(part.trim(), scripts, options.workspaceBuild) || options.setup?.(part.trim()),
      )
    ) {
      return undefined;
    }

    const command = options.unwrap?.(last) ?? last;
    const alias = SCRIPT.exec(command)?.[1];

    if (!alias || !Object.hasOwn(scripts, alias)) {
      return command;
    }

    // Built-in commands can take precedence over a same-named package script.
    if (entry === "test" && !/^(?:(?:npm|pnpm|bun|yarn) run |pnpm test(?::|$))/u.test(command)) {
      return undefined;
    }

    name = alias;
  }

  return undefined;
}
