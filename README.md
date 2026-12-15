# Hiring Workbench

A local recruiting workspace with account sign-in, job and stage counts, candidate records, interview rounds and feedback, offers, onboarding, and a review queue. The workspace starts with fictional candidates and roles.

## Run in VS Code

1. Open this directory in VS Code. Use Node.js 24 or later.
2. Run **Start Hiring Workbench** from Run and Debug, or run the following in the integrated terminal.

   ```sh
   npm start
   ```

3. Open [the local workspace](http://127.0.0.1:4173). Create the administrator account on first launch. An existing local account becomes the administrator and keeps its password. Sign in again after upgrading. Run ```npm test``` to check the application and API.

The server binds to localhost. It uses a SQLite database under ```data/```, which Git ignores. Set ```WORKBENCH_PORT``` to use a different port. The app has no external package dependencies.

## Try a hiring workflow

1. Open **Automations** and enable **Start screening**.
2. Add a candidate using a fictional email. The candidate goes to Screening and a message draft appears in **Review queue**.
3. Click the relevant count in the hiring-stage table and open the candidate. Schedule a future interview in a specific round and record feedback there. With Interview confirmation enabled, a new draft appears.
4. Move the candidate to **Offer Negotiation TA**, draft the offer, and review it in the queue. In the candidate’s details, record that the offer was sent and then record acceptance.
5. Review the onboarding tasks in **Review queue**. Mark the joining kit complete to move the candidate to **Yet to Join**, and confirm they joined to mark them **Hired**.

## Staff accounts

On **Staff accounts**, an administrator can create Administrator, Recruiter, and Interviewer accounts. Share each initial password privately. Staff can change their own password after signing in.

- Administrators manage staff and use the recruiting workspace.
- Recruiters manage jobs, candidates, schedules, and calendar invites.
- Interviewers see their assigned interviews and can submit feedback on those rounds. Candidate contact information, offers, and the broader recruiting pipeline are outside this view.

## Microsoft 365 calendar invitations

Ask your Microsoft 365 administrator for an Entra app registration and a dedicated Exchange Online organizer mailbox. The app needs permission to create and update calendar events for that mailbox. Work with IT to scope its access to that mailbox through [Exchange Online RBAC for Applications](https://learn.microsoft.com/en-us/exchange/permissions-exo/application-rbac).

Set these environment variables on the server, or put them in a local ignored ```.env``` file and run ```node --env-file=.env server.mjs```.

| Variable | Value |
|---|---|
| ```GRAPH_TENANT_ID``` | Microsoft Entra directory ID |
| ```GRAPH_CLIENT_ID``` | App registration client ID |
| ```GRAPH_CLIENT_SECRET``` | App credential from the company’s secret store |
| ```GRAPH_ORGANIZER``` | Organizer mailbox user principal name |

Schedule an interview with its time, duration, and optional interviewer and location or meeting link. Review the recipients in **Send calendar invite** before confirming. Microsoft sends an actual calendar invitation when it accepts the event. After rescheduling, choose **Send calendar update** to update the same event. Keep the same organizer mailbox for existing invitations. The interview shows its send status and supports retrying a failed delivery. The sample `@example.test` candidates are blocked from live sends.

## Shared access

By default the app listens on localhost. To serve a shared instance, create the administrator in local mode on the same database first. Set ```WORKBENCH_PUBLIC_URL``` to the bare HTTPS origin, and route it to the service through an HTTPS reverse proxy that preserves the Host header. ```WORKBENCH_BIND``` can be set when the reverse proxy needs to reach a separate container. Put ```WORKBENCH_DATA_DIR``` on a persistent, private volume. Shared mode requires an existing administrator and uses secure session cookies.

Candidate imports and SharePoint integration are future phases. Candidate and account data belong on the server’s private data volume. Source code can stay in GitHub.
