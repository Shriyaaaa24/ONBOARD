# Hiring Workbench

A local recruiting workspace with a candidate pipeline, roles, configurable workflow rules, and a review queue. The workspace starts with fictional candidates and roles.

## Run in VS Code

1. Open this directory in VS Code. Use Node.js 24 or later.
2. Run **Start Hiring Workbench** from Run and Debug, or run the following in the integrated terminal.

   ```sh
   npm start
   ```

3. Open [the local workspace](http://127.0.0.1:4173). Run ```npm test``` to check the application and API.

The server binds to localhost. It uses a SQLite database under ```data/```, which Git ignores. Set ```WORKBENCH_PORT``` to use a different port. The app has no external package dependencies.

## Try a hiring workflow

1. Open **Automations** and enable **Start screening**.
2. Add a candidate using a fictional email. The candidate goes to Screening and a message draft appears in **Review queue**.
3. Open the candidate and schedule a future interview. With Interview confirmation enabled, the candidate moves to Interview and a new draft appears.
4. Move the candidate to Offer. Review the generated offer task, then record offer acceptance in the candidate’s details.
5. Check **Review queue** for the onboarding tasks and open the candidate to see the activity history.

All message drafts stay in the local review queue. External email, calendars, job boards, AI interviews, identity verification, signatures, background checks, and HR-system integrations require separate implementation and credentials. Use fictional data while evaluating this local, single-user application.
