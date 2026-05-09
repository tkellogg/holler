export function App() {
  return (
    <div style={{ display: "flex", height: "100vh", margin: 0 }}>
      <aside
        style={{
          width: 240,
          borderRight: "1px solid #ddd",
          padding: 12,
          fontFamily: "system-ui, sans-serif",
        }}
      >
        <h1 style={{ fontSize: 16, margin: 0 }}>Holler</h1>
        <p style={{ fontSize: 12, color: "#666" }}>
          Voice agent + work queue go here.
        </p>
      </aside>
      <main style={{ flex: 1 }}>
        <iframe
          title="preview"
          src="about:blank"
          style={{ width: "100%", height: "100%", border: 0 }}
        />
      </main>
    </div>
  );
}
