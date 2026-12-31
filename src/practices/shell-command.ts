/** Shell separators inside quoted arguments do not introduce a new command. */
export function invokesShellCommand(source: string, pattern: RegExp): boolean {
  let quote = "";
  let escaped = false;
  let comment = false;
  let command = "";

  for (const character of source) {
    if (comment && character !== "\n") {
      continue;
    }

    comment = false;

    if (escaped) {
      command += character;
      escaped = false;
    } else if (character === "\\" && quote !== "'") {
      escaped = true;
    } else if (quote) {
      command += character;

      if (character === quote) {
        quote = "";
      }
    } else if (character === "'" || character === '"' || character === "`") {
      quote = character;
      command += character;
    } else if (character === "#" && (!command || /\s$/u.test(command))) {
      if (pattern.test(command)) {
        return true;
      }

      comment = true;
      command = "";
    } else if (/[;&|()\n\r]/u.test(character)) {
      if (pattern.test(command)) {
        return true;
      }

      command = "";
    } else {
      command += character;
    }
  }

  return pattern.test(command);
}

// Limit this exception to literal metadata queries used as data. A substitution
// in command position, an unknown program or nested shell syntax needs review.
const METADATA =
  /^\$\((?:uname -[ms]|date \+%s|git rev-parse HEAD(?:\^[1-9])?|(?:dirname|basename) "\$[A-Za-z_]\w*"|mktemp -d "\$[A-Za-z_]\w*\/[\w.-]+")\)/u;

function metadataLength(source: string, start: number, quote: number, offset: number): number {
  // Bound both slices even for a long line with thousands of substitutions.
  if (quote - start > 160) {
    return 0;
  }

  const prefix = source.slice(start, quote).trimStart();

  if (
    !/^(?:(?:export )?[A-Za-z_]\w*=|node |(?:(?:if )?(?:test|\[)|printf|echo|cp) [^;&|()<>\\]*)$/u.test(
      prefix,
    )
  ) {
    return 0;
  }

  return METADATA.exec(source.slice(offset, offset + 128))?.[0].length ?? 0;
}

/**
 * Command substitutions the splitter cannot see into: `$(` inside double
 * quotes and backticks. Unquoted `$(…)` is already split into its own commands.
 */
export function hidesCommandSubstitution(source: string): boolean {
  let quote = "";
  let escaped = false;
  let previous = "";
  let comment = false;
  let start = 0;
  let quoteStart = 0;
  let query = false;

  for (let index = 0; index < source.length; index++) {
    const character = source[index];

    if (comment) {
      // Quotes and backticks in a comment are text, not shell syntax.
      comment = character !== "\n";

      if (!comment) {
        start = index + 1;
      }

      previous = character;

      continue;
    }

    if (escaped) {
      escaped = false;
      previous = "";

      continue;
    }

    if (character === "\\" && quote !== "'") {
      escaped = true;
    } else if (character === "`" && quote !== "'") {
      return true;
    } else if (quote) {
      if (quote === '"' && character === "$" && source[index + 1] === "(") {
        const length = metadataLength(source, start, quoteStart, index);

        if (!length) {
          return true;
        }

        index += length - 1;
        previous = ")";
        query = true;

        continue;
      }

      if (character === quote) {
        quote = "";
      }
    } else if (character === "#" && (!previous || /[\s;&|()]/u.test(previous))) {
      comment = true;
    } else if (character === "'" || character === '"') {
      quoteStart = index;
      quote = character;
    } else if (/[;&|()\n\r]/u.test(character)) {
      start = index + 1;
    }

    previous = character;
  }

  return query && quote !== "";
}
