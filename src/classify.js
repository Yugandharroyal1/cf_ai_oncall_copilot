// Alert classification helpers. Pure functions, so the eval script can import them too.
import { CATEGORIES } from "./runbooks.js";

// Keyword backup, used when the model reply can't be parsed or picks "general".
const KEYWORDS = [
  ["dns", /\b(dns|nxdomain|servfail|resolv\w*|nameserver|dig)\b/i],
  ["tls", /\b(tls|ssl|cert\w*|handshake|https? ?error 52[56])\b/i],
  ["http_5xx", /\b(5\d\d|5xx|internal server error|bad gateway|gateway timeout|service unavailable)\b/i],
  ["latency", /\b(latency|slow|p9\d|response time|timeouts?)\b/i],
  ["bgp", /\b(bgp|route leak|prefix|asn|peering)\b/i],
  ["resource", /\b(cpu|memory|oom|disk|load average|throttl\w*)\b/i],
];

export function keywordCategory(alert) {
  for (const [cat, re] of KEYWORDS) if (re.test(alert)) return cat;
  return "general";
}

export function parseClassification(response, alert = "") {
  const fallback = { category: keywordCategory(alert), severity: "sev3", summary: "Classified by keyword rules." };
  try {
    // Workers AI may return the JSON already parsed as an object, or as text.
    let obj = response;
    if (typeof response !== "object" || response === null) {
      const text = String(response);
      const match = text.match(/\{[\s\S]*\}/);
      obj = JSON.parse(match ? match[0] : text);
    }
    let category = CATEGORIES.includes(obj.category) ? obj.category : "general";
    if (category === "general") category = keywordCategory(alert);
    return {
      category,
      severity: ["sev1", "sev2", "sev3"].includes(obj.severity) ? obj.severity : "sev3",
      summary: String(obj.summary || fallback.summary).slice(0, 300),
    };
  } catch {
    return fallback;
  }
}
