import type { RadioExtract } from "@springfield/ham-radio-api";
import { decodeInteger } from "./placeholders.js";

export const applyExtracts = (
  payload: Uint8Array,
  extract: Record<string, RadioExtract> | undefined,
): Record<string, string | number | number[]> => {
  if (!extract) {
    return {};
  }

  const out: Record<string, string | number | number[]> = {};

  for (const [name, rule] of Object.entries(extract)) {
    const sliceEnd = rule.length === undefined ? payload.length : rule.offset + rule.length;
    const slice = payload.slice(rule.offset, sliceEnd);

    switch (rule.type) {
      case "ascii": {
        let text = new TextDecoder().decode(slice);
        if (rule.trim === "nul") {
          const index = text.indexOf("\0");
          if (index >= 0) {
            text = text.slice(0, index);
          }
        }
        out[name] = text;
        break;
      }
      case "bytes":
        out[name] = Array.from(slice);
        break;
      case "hex":
        out[name] = [...slice].map((byte) => byte.toString(16).padStart(2, "0")).join("");
        break;
      default:
        out[name] = decodeInteger(slice, 0, rule.type);
        break;
    }
  }

  return out;
};