export interface Env {
  /** Comma-separated secrets. The first one seals; all of them open, which allows rotation. */
  KAMPUS_KEY: string;
  STATS?: AnalyticsEngineDataset;
  /** "1" only in local development: permits http://localhost Moodle sites. */
  DEV_ALLOW_LOCAL?: string;
  /** Where users reach Kampus when another site passes requests on, such as https://example.com/apps/kampus */
  PUBLIC_URL?: string;
  /** Folder with the app.css of a design. Without it the pages keep their plain look. */
  DESIGN_URL?: string;
}

export type Role = "student" | "grader" | "teacher";
/** What needs the user's approval before it runs. */
export type Approval = "readonly" | "all" | "sensitive" | "none";
export type Lang = "he" | "en";

/** Everything Kampus knows about a connection. It lives only inside the sealed tokens the AI client holds. */
export interface Connection {
  site: string;
  token: string;
  userid: number;
  role: Role;
  approval: Approval;
  lang: Lang;
  tz: string;
  /** Unix seconds after which the connection is dead, whatever is refreshed. */
  ends: number;
}
