# Roadmap

- [x] Add confirmed Telegram web permissions and room-code controls using shared server helpers
- [x] Add confirmation to the existing IT Admin code buttons
- [x] Test code authorization, confirmation and rotation without changing live student data
- [ ] Publish and test new Telegram code controls from owner account — waiting on owner publication and Telegram access

- [x] Add private Telegram student/teacher ID lookup and confirmed detail editing
- [x] Test authorization, edit confirmation, cancellation, and unchanged student flows
- [ ] Publish Telegram lookup/edit updates and check from the owner's Telegram account — waiting on owner publication and Telegram access

- [x] Fix compact staff PDF download icons on phone and laptop
- [x] Add owner-only Telegram admin sign-in, confirmed student resets, device clearing, status, broadcasts and lock
- [x] Verify Telegram authorization and existing student flows with isolated tests; verify download icon in browser

- [x] Page-batched PDF engine, universal percentage progress and compact staff download rings
- [x] Verify PDF downloads and run regression tests

- [x] Move app, database (roster, 106 students with PINs, 9 papers, class tests, bot history) and 106 photos into this project
- [x] Staff passwords and Telegram bot token saved
- [x] Student portal liquid-glass polish (choices untouched)
- [x] Unlimited offline exam mode with amber/green status pill
- [x] Single-device student binding + IT Admin "Clear Device Binding"
- [x] IT Admin Server Control & Traffic Gate
- [x] Teacher marks round filter (table, stats and Excel)
- [x] Exam PDF download for Director and teachers
- [x] Point the Vercel proxy at the new published portal address
- [ ] Publish updated portal and redeploy Vercel — waiting on owner deployment actions
- [x] Re-point the Telegram bot webhook to the live site (verified: live site accepts the bot's secret)
- [x] Sealed offline submissions with durable retry and server acknowledgement
- [x] Cached profile recovery without offline exam entry or results access
- [x] Offline departure warnings and recovery tests
- [ ] Verify cold offline reopening on published site — requires owner publication and generated service worker deployment
