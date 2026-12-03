export const categories = ['bug', 'ui', 'idea'] as const;
export const statuses = ['open', 'resolved'] as const;
export const maxBodyBytes = 512 * 1024;
export const maxScreenshotChars = 420_000;

export type Category = typeof categories[number];
export type Status = typeof statuses[number];
export interface Context {
  url: string;
  viewport: { width: number; height: number };
  userAgent: string;
  capturedAt: string;
  errors: string[];
  screenshot?: string;
}
export interface ReportInput {
  projectKey: string;
  description: string;
  category: Category;
  email?: string;
  context: Context;
}
export interface Report extends ReportInput {
  id: string;
  status: Status;
  createdAt: string;
}
export interface Project {
  projectKey: string;
  name: string;
  hideBadge: boolean;
  webhookUrl?: string;
  userId?: string;
  /** owner/repo that receives an issue for every new report. */
  githubRepo?: string;
  /** Fine-grained token with Issues: Read & write. Stored server-side only; never sent to the browser. */
  githubToken?: string;
}
export interface User {
  id: string;
  email: string;
  passwordHash: string;
  createdAt: string;
}
/** The signed-in account and its fair-use limits; null limits mean unlimited (the owner account). */
export interface Me {
  email: string;
  owner: boolean;
  projectCount: number;
  projectLimit: number | null;
  reportsThisMonth: number;
  monthlyReportLimit: number | null;
  /** Webhook delivery works on Node and on Cloudflare Workers. */
  webhooksSupported: boolean;
}
export type ReportSummary = Pick<Report, 'id' | 'description' | 'category' | 'status' | 'createdAt'> & { hasScreenshot: boolean };
export type ReportPage = { items: ReportSummary[]; total: number; limit: number; offset: number };
export interface ProjectView extends Omit<Project, 'webhookUrl' | 'userId' | 'githubToken'> {
  webhookConfigured: boolean;
  githubConnected: boolean;
  snippet: string;
}
