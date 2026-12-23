// Small built-in runbook library. The triage workflow picks one based on the
// alert category the LLM assigns, so answers stay grounded in known steps.
export const RUNBOOKS = {
  dns: {
    title: "DNS resolution failures",
    steps: [
      "Run `dig +trace <name>` to see where resolution breaks (root, TLD, authoritative).",
      "Check recent DNS record changes and TTLs; a bad record can persist until TTL expires.",
      "Compare answers from several resolvers (`dig @1.1.1.1`, `dig @8.8.8.8`).",
      "If authoritative servers time out, check their health and any rate limiting.",
    ],
  },
  tls: {
    title: "TLS / certificate errors",
    steps: [
      "Run `openssl s_client -connect <host>:443 -servername <host>` and read the chain.",
      "Check certificate expiry, hostname/SAN match, and that intermediates are served.",
      "Confirm SNI is sent and the right certificate is selected for the hostname.",
      "Check for recent cert rotations or config pushes that changed the bundle.",
    ],
  },
  http_5xx: {
    title: "Elevated HTTP 5xx errors",
    steps: [
      "Split errors by status code (500/502/503/504) and by origin, region, and data center.",
      "502/504 usually mean the origin is unreachable or slow; check origin health and timeouts.",
      "Look for a recent deploy or config change that lines up with the spike; roll back if so.",
      "Check reverse proxy (Nginx/HAProxy) logs for upstream errors and connection limits.",
    ],
  },
  latency: {
    title: "High latency",
    steps: [
      "Find where time is spent: DNS, TCP connect, TLS handshake, time to first byte, or transfer.",
      "Compare p50 vs p99; a p99-only spike points to queueing, GC pauses, or a slow dependency.",
      "Check CPU, memory, and network saturation on the affected hosts (`top`, `vmstat`, `ss -s`).",
      "Check for a routing change (BGP path, anycast shift) sending traffic to a farther location.",
    ],
  },
  bgp: {
    title: "BGP / routing anomalies",
    steps: [
      "Confirm which prefixes are affected and from which locations (looking glass, route collectors).",
      "Check session state with peers and any recent route announcements or withdrawals.",
      "Look for route leaks or hijacks: unexpected origin AS or AS-path for the prefix.",
      "If a location is unhealthy, withdraw its anycast announcement to drain traffic safely.",
    ],
  },
  resource: {
    title: "Host resource exhaustion (CPU, memory, disk)",
    steps: [
      "Identify the resource: `top`/`htop` for CPU, `free -m` for memory, `df -h` and `df -i` for disk.",
      "Find the top consumer process and check for a runaway job, leak, or log explosion.",
      "For full disks, check large or deleted-but-open files (`lsof +L1`) and log rotation.",
      "Mitigate (restart, clear space, shift traffic) first, then find the root cause.",
    ],
  },
  general: {
    title: "General incident triage",
    steps: [
      "Confirm impact: which users, regions, and services, and since when.",
      "Check for recent changes (deploys, config pushes, infra changes) around the start time.",
      "Check dashboards for the four golden signals: latency, traffic, errors, saturation.",
      "Communicate status early, assign roles, and record a timeline as you go.",
    ],
  },
};

export const CATEGORIES = Object.keys(RUNBOOKS);
