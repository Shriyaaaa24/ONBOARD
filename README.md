# Hiring Workbench

A local recruiting workspace with account sign-in, job and stage counts, candidate records, interview rounds and feedback, offers, onboarding, and a review queue. The workspace starts with fictional candidates and roles.

## Run in VS Code

1. Open this directory in VS Code. Use Node.js 24 or later.
2. Run **Start Hiring Workbench** from Run and Debug, or run the following in the integrated terminal.

   ```sh
   npm start
   ```

3. Open [the local workspace](http://127.0.0.1:4173). Set up the local workspace account the first time you open it. Run ```npm test``` to check the application and API.

The server binds to localhost. It uses a SQLite database under ```data/```, which Git ignores. Set ```WORKBENCH_PORT``` to use a different port. The app has no external package dependencies.

## Try a hiring workflow

1. Open **Automations** and enable **Start screening**.
2. Add a candidate using a fictional email. The candidate goes to Screening and a message draft appears in **Review queue**.
3. Click the relevant count in the hiring-stage table and open the candidate. Schedule a future interview in a specific round and record feedback there. With Interview confirmation enabled, a new draft appears.
4. Move the candidate to **Offer Negotiation TA**, draft the offer, and review it in the queue. In the candidate’s details, record that the offer was sent and then record acceptance.
5. Review the onboarding tasks in **Review queue**. Mark the joining kit complete to move the candidate to **Yet to Join**, and confirm they joined to mark them **Hired**.

The local application supports one workspace account. All message drafts stay in the review queue. Shared hosting, company sign-in and permissions, external email and calendars, and import from an existing recruiting website or SharePoint are future phases. Use fictional data while evaluating the local application.
