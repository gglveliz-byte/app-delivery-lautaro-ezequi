import { neuroConnectorRouter } from "./neuro-connector-router";
import { accountDeletionRouter } from "./account-deletion-router";
import { loginRouter } from "./login-router";
import { customerRouter } from "./customer-router";
import { commerceRouter } from "./commerce-router";
import { productRouter } from "./product-router";
import { driverRouter } from "./driver-router";
import { orderRouter } from "./order-router";
import { chatRouter } from "./chat-router";
import { commercialRouter } from "./commercial-router";
import { adminRouter } from "./admin-router";
import { categoryRouter } from "./category-router";
import { settingsRouter } from "./settings-router";
import { claimRouter } from "./claim-router";
import { paymentRouter } from "./payment-router";
import { incidentRouter } from "./incident-router";
import { settlementRouter } from "./settlement-router";
import { sessionRouter } from "./session-router";
import { createRouter, publicQuery } from "./middleware";

export const appRouter = createRouter({
  ping: publicQuery.query(() => ({ ok: true, ts: Date.now() })),
  login: loginRouter,
  customer: customerRouter,
  commerce: commerceRouter,
  product: productRouter,
  driver: driverRouter,
  order: orderRouter,
  chat: chatRouter,
  admin: adminRouter,
  accountDeletion: accountDeletionRouter,
  claim: claimRouter,
  payment: paymentRouter,
  incident: incidentRouter,
  settlement: settlementRouter,
  session: sessionRouter,
  neuroConnector: neuroConnectorRouter,
  commercial: commercialRouter,
  category: categoryRouter,
  settings: settingsRouter,
});

export type AppRouter = typeof appRouter;
