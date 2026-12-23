import type { CheckResult } from "../../api/contract";
import type { ConfigValue } from "../config-value";
import { checkLabel, type Check } from "../schema";
import { z } from "zod";

const DiagnosticText = z.string();

/** Evidence stays structured until the result is prepared for storage. */
export interface CheckOutcome {
  state: CheckResult["state"];
  path?: string | null;
  expected?: ConfigValue;
  actual?: ConfigValue;
  detail?: string | null;
}

const MAX_DIAGNOSTIC_BYTES = 2 * 1024;

const DIAGNOSTIC_TRUNCATION_SUFFIX = "… [truncated for storage]";

const diagnosticEncoder = new TextEncoder();

function stringified(value: ConfigValue): string | null {
  const text = DiagnosticText.safeParse(value);

  if (text.success) {
    return text.data;
  }

  const serialized = JSON.stringify(value);

  return serialized ?? null;
}

interface DiagnosticPreview {
  text: string | null;
  truncated: boolean;
}

function encodedDiagnosticBytes(text: string): number {
  return diagnosticEncoder.encode(JSON.stringify(text)).byteLength;
}

function diagnosticPreview(value: ConfigValue): DiagnosticPreview {
  const text = stringified(value);

  if (
    text === null ||
    (text.length <= MAX_DIAGNOSTIC_BYTES && encodedDiagnosticBytes(text) <= MAX_DIAGNOSTIC_BYTES)
  ) {
    return { text, truncated: false };
  }

  // Each UTF-16 unit needs at least one JSON byte. Search only that bounded prefix,
  // at code point boundaries so a multibyte character is never split.
  const characters = Array.from(text.slice(0, MAX_DIAGNOSTIC_BYTES));

  const preview = (length: number) =>
    characters.slice(0, length).join("") + DIAGNOSTIC_TRUNCATION_SUFFIX;

  let low = 0;
  let high = characters.length;

  while (low < high) {
    const middle = Math.ceil((low + high) / 2);

    if (encodedDiagnosticBytes(preview(middle)) > MAX_DIAGNOSTIC_BYTES) {
      high = middle - 1;
    } else {
      low = middle;
    }
  }

  return { text: preview(low), truncated: true };
}

export function formatCheckResult(check: Check, outcome: CheckOutcome): CheckResult {
  const absentDiagnostic: DiagnosticPreview = { text: null, truncated: false };

  const expected =
    outcome.expected === undefined ? absentDiagnostic : diagnosticPreview(outcome.expected);

  const actual =
    outcome.actual === undefined ? absentDiagnostic : diagnosticPreview(outcome.actual);

  const detail =
    outcome.detail === undefined || outcome.detail === null
      ? absentDiagnostic
      : diagnosticPreview(outcome.detail);

  const detailText =
    expected.truncated || actual.truncated
      ? diagnosticPreview(
          detail.text
            ? `${detail.text} Diagnostic values were truncated for storage.`
            : "Diagnostic values were truncated for storage.",
        ).text
      : detail.text;

  return {
    type: check.type,
    label: checkLabel(check),
    state: outcome.state,
    path: outcome.path ?? null,
    expected: expected.text,
    actual: actual.text,
    detail: detailText,
  };
}
