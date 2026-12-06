import { createAdminWorkerHandler } from "./handler.js";
import { createFirebaseAdminServices } from "./firebase-admin-service.js";
import type { WorkerEnv } from "./handler.js";

const handler = createAdminWorkerHandler(createFirebaseAdminServices());

export default {
  fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handler(request, env);
  }
};
