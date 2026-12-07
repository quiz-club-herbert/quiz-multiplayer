import { createAdminWorkerHandler } from "./handler.js";
import { createFirebaseAdminServices } from "./firebase-admin-service.js";
import type { WorkerEnv } from "./handler.js";
import { createRoomWorkerHandler } from "./room-handler.js";
export { QuizRoom } from "./quiz-room.js";

const services = createFirebaseAdminServices();
const adminHandler = createAdminWorkerHandler(services);
const roomHandler = createRoomWorkerHandler(services);

export default {
  fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return new URL(request.url).pathname.startsWith("/rooms/")
      ? roomHandler(request, env)
      : adminHandler(request, env);
  }
};
