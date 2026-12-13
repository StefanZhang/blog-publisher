# Publisher maintenance

This is a trusted deployment controller, not the blog source repository. Daily content agents have no Contents write permission here and never receive Cloudflare credentials. Bootstrap owner identity is only for this user-authorized setup.

Do not add private blog content, pictures, ZIPs, receipts containing site content, or secret files. Do not run scripts supplied by an artifact. Upload only `site/` after trusted seal and control-file checks. Keep all Actions and Wrangler versions pinned. Use protected main. Per the owner's decision, website maintenance dispatches automatically verify previews in content-auto for the exact reviewed baseline, build and hash. Keep the production reviewer for COM promotion and the preview reviewer for standalone Worker or credential jobs. A CN maintenance dispatch authorizes public delivery only after full preview verification and service checks. Follow docs/PRODUCTION.md.

Changes to policy or workflows require a dedicated reviewed PR. Run npm test, Python ZIP tests and actionlint. Never update control hashes automatically from an unreviewed release. A successful build is not a successful deployment; verify the published bytes and all historical paths.

CN handoff uses only fixed-schema public metadata in a cn-pilot Deployment. Keep preview receipt schema 2 compatible. Never copy private content/ZIPs to this repository or run artifact scripts. A Deployment success is readiness only: the VPS consumer must require the entire controller run completed/success and match attempt/commit/main/workflow before installation. No new secrets, SSH credentials, workflow Environment or contents:write permission for this handoff.

## Owner-authorized content publication

Follow docs/CONTENT-PUBLICATION.md. The explicit user decision authorizes a separate content-auto environment and automatic paired publication after an eligible content, style or frontend PR passes both source CI checks and is merged by the owner-authorized local command or by Stefan. It records the GitHub account identity; the web UI does not require another click for this scoped path. Keep source write access out of the publisher. Preserve the human reviewers on the existing preview and production environments. Never approve on behalf of the user. The publisher may deploy pinned likes code with new known-ids only, preserving all other service state. Upgrade the HK receiver only through the GitHub-verified upgrade entry, never hotpatch the node. Keep formal DNS cutover separate. enabled=false means staged, not live.

UI changes require the same owner as author and merger, current PR checks and exact Git blob provenance. Do not exempt frontend files from the reviewed baseline, mix in maintenance paths or execute scripts supplied by the private archive. Keep both previews, service checks, COM promotion, HK handoff and independent dual-site verification.
