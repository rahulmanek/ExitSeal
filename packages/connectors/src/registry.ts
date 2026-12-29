import type { ConnectorAdapter } from "./types";
import { entraIdConnector } from "./providers/entra-id";
import { googleWorkspaceConnector } from "./providers/google-workspace";
import { oktaConnector } from "./providers/okta";
import { awsIamConnector } from "./providers/aws-iam";
import { slackConnector } from "./providers/slack";
import { githubConnector } from "./providers/github";
import { gitlabConnector } from "./providers/gitlab";
import { zoomConnector } from "./providers/zoom";
import { salesforceConnector } from "./providers/salesforce";
import { atlassianConnector } from "./providers/atlassian";
import { onepasswordConnector } from "./providers/onepassword";
import { intuneConnector } from "./providers/intune";
import { jamfConnector } from "./providers/jamf";
import {
  bamboohrConnector,
  workdayConnector,
  ripplingConnector,
} from "./providers/hris";
import {
  slackChatopsConnector,
  teamsChatopsConnector,
  jiraTicketingConnector,
  serviceNowConnector,
} from "./providers/chatops";

export const CONNECTOR_REGISTRY: Record<string, ConnectorAdapter> = {
  entra_id: entraIdConnector,
  google_workspace: googleWorkspaceConnector,
  okta: oktaConnector,
  aws_iam: awsIamConnector,
  slack: slackConnector,
  github: githubConnector,
  gitlab: gitlabConnector,
  zoom: zoomConnector,
  salesforce: salesforceConnector,
  atlassian: atlassianConnector,
  onepassword: onepasswordConnector,
  intune: intuneConnector,
  jamf: jamfConnector,
  bamboohr: bamboohrConnector,
  workday: workdayConnector,
  rippling: ripplingConnector,
  slack_chatops: slackChatopsConnector,
  teams_chatops: teamsChatopsConnector,
  jira_ticketing: jiraTicketingConnector,
  servicenow: serviceNowConnector,
};

export function getConnectorAdapter(provider: string): ConnectorAdapter | undefined {
  return CONNECTOR_REGISTRY[provider];
}

export function listConnectorAdapters(): ConnectorAdapter[] {
  return Object.values(CONNECTOR_REGISTRY);
}
