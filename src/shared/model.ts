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
export type Plan = 'free' | 'pro';
export interface Project {
  projectKey: string;
  name: string;
  hideBadge: boolean;
  plan?: Plan;
  webhookUrl?: string;
  userId?: string;
}
export interface User {
  id: string;
  email: string;
  passwordHash: string;
  plan: Plan;
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
  createdAt: string;
}
export type UserBilling = Pick<User, 'plan' | 'stripeCustomerId' | 'stripeSubscriptionId'>;
export interface Me {
  email: string;
  plan: Plan;
  owner: boolean;
  projectLimit: number | null;
  monthlyReportLimit: number | null;
  billingConfigured: boolean;
  billingPortal: boolean;
}
export type ReportSummary = Pick<Report, 'id' | 'description' | 'category' | 'status' | 'createdAt'> & { hasScreenshot: boolean };
export type ReportPage = { items: ReportSummary[]; total: number; limit: number; offset: number };
export interface ProjectView extends Omit<Project, 'webhookUrl' | 'userId'> {
  webhookConfigured: boolean;
  snippet: string;
}
