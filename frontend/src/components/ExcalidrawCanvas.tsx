import { Excalidraw } from '@excalidraw/excalidraw';

export function ExcalidrawCanvas() {
  return (
    <div className="h-[680px] w-full overflow-hidden rounded-2xl border border-[#eceae6] bg-white shadow-sm">
      <Excalidraw
        theme="light"
        UIOptions={{
          canvasActions: {
            saveToActiveFile: false,
            loadScene: true,
            export: { saveFileToDisk: true },
            toggleTheme: true,
          },
        }}
      />
    </div>
  );
}

export default ExcalidrawCanvas;
