export const APP_CONFIG = {
  github: {
    organization: "bionexo-tasy",
    repositories: [
      "emr-tasy-plsql",
      "emr-tasy-frontend",
      "emr-tasy-backend",
    ],
  },
  azureDevOps: {
    organization: "emr-cm",
    project: "EMR",
    queryId: "1115d570-fcad-44b2-91f8-c658a04125b8",
  },
  jira: {
    apiBaseUrl: "https://api.tasy.com.br/api/jira/issues",
  },
} as const;

/** Meta diária de horas usada na tela "Minhas Horas". */
export const DAILY_HOURS_TARGET = 8;

export type AppConfig = typeof APP_CONFIG;
