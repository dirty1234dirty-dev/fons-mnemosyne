# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.2.x | yes |
| earlier | no |

## Reporting a vulnerability

Do not open a public issue with working exploit details.

Report privately through the contact link at [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne), using the subject line **Fons-Mnemosyne security**. Include:

- the affected version or commit;
- operating system and Node.js version;
- a minimal reproduction or proof of concept;
- the impact and required preconditions;
- whether the issue affects the ledger, CLI, HTTP API, MCP server, recorder, or documentation.

Redact tokens, credentials, private paths, and workspace contents from reports and logs. Never send a live token.

## Scope

In scope:

- hash-chain verification, sequence handling, and metadata consistency;
- lock, atomic-write, and crash-recovery behavior;
- path traversal, symlink/junction handling, and shadow Git restore safety;
- redaction of tool input, tool output, and private paths;
- HTTP authentication, loopback binding, and MCP tool boundaries;
- tombstone visibility and time-range forget/restore;
- document index integrity.

Out of scope:

- issues that require a already-compromised local account or operating system;
- vulnerabilities in third-party services or dependencies without an exploitable path in this project;
- social engineering;
- denial of service against your own local instance.

If you are unsure, report it anyway.

## Safe harbor

Good-faith research is welcome. Do not access data you do not own, do not disrupt other users, and give the maintainers reasonable time to investigate and fix the issue before public disclosure. We will not pursue legal action for good-faith testing that follows these rules.

## Response

This is a single-maintainer local-first project, so there is no guaranteed SLA. We will acknowledge the report, investigate, and coordinate disclosure and credit when possible.

## Operational notes

- The HTTP API has no TLS, RBAC, rate limiting, or multi-tenancy. Do not expose it directly to the internet.
- Soft deletion does not physically erase the ledger or content-addressed blobs. True compliance deletion needs a separate compaction/rewrite process.
- Shadow Git stores workspace file contents. Exclude sensitive files, and rotate any credential that may have been committed.
