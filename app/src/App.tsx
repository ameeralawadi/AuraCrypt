import { WorkspaceProvider } from "./workspace";
import { Layout } from "./Layout";
export default function App() {
  return (
    <WorkspaceProvider>
      <Layout />
    </WorkspaceProvider>
  );
}
