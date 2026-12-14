import { type RouteConfig, index, route } from "@react-router/dev/routes";

export default [index("routes/queue.tsx"), route("cases/:intakeId", "routes/case.tsx")] satisfies RouteConfig;
