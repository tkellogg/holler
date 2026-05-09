import "./styles.css";
import { HollerProvider } from "./HollerContext";
import { Sidebar } from "./components/Sidebar";
import { Preview } from "./components/Preview";
import { PermissionModal } from "./components/PermissionModal";

export function App() {
  return (
    <HollerProvider>
      <div className="layout">
        <Sidebar />
        <Preview />
      </div>
      <PermissionModal />
    </HollerProvider>
  );
}
