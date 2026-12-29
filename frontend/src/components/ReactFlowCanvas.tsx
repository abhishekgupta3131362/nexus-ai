import { useCallback, useState } from 'react';
import {
  addEdge,
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Download, Plus, RotateCcw, Trash2 } from 'lucide-react';

type NodeKind = 'startEnd' | 'process' | 'decision' | 'action';

const NODE_STYLES: Record<NodeKind, { background: string; border: string; color: string; borderRadius: string }> = {
  startEnd: {
    background: '#b2f5ea',
    border: '3px solid #047857',
    color: '#064e3b',
    borderRadius: '10px',
  },
  process: {
    background: '#dbeafe',
    border: '3px solid #1d4ed8',
    color: '#1e3a8a',
    borderRadius: '10px',
  },
  decision: {
    background: '#fed7aa',
    border: '3px solid #ea580c',
    color: '#7c2d12',
    borderRadius: '18px',
  },
  action: {
    background: '#bbf7d0',
    border: '3px solid #15803d',
    color: '#14532d',
    borderRadius: '10px',
  },
};

const INITIAL_NODES: Node[] = [
  {
    id: 'start',
    position: { x: 280, y: 20 },
    data: { label: 'Start' },
    style: { ...NODE_STYLES.startEnd, width: 140, fontWeight: 600, textAlign: 'center' },
  },
  {
    id: 'receive',
    position: { x: 270, y: 120 },
    data: { label: 'Receive order' },
    style: { ...NODE_STYLES.process, width: 160, fontWeight: 600, textAlign: 'center' },
  },
  {
    id: 'stock',
    position: { x: 280, y: 230 },
    data: { label: 'In stock?' },
    style: { ...NODE_STYLES.decision, width: 140, fontWeight: 600, textAlign: 'center' },
  },
  {
    id: 'restock',
    position: { x: 100, y: 350 },
    data: { label: 'Restock item' },
    style: { ...NODE_STYLES.action, width: 160, fontWeight: 600, textAlign: 'center' },
  },
  {
    id: 'ship',
    position: { x: 440, y: 350 },
    data: { label: 'Ship order' },
    style: { ...NODE_STYLES.action, width: 160, fontWeight: 600, textAlign: 'center' },
  },
  {
    id: 'end',
    position: { x: 280, y: 470 },
    data: { label: 'End' },
    style: { ...NODE_STYLES.startEnd, width: 140, fontWeight: 600, textAlign: 'center' },
  },
];

const EDGE_BASE = {
  type: 'smoothstep',
  style: { stroke: '#475569', strokeWidth: 2.5 },
  markerEnd: { type: MarkerType.ArrowClosed, color: '#475569', width: 18, height: 18 },
};

const INITIAL_EDGES: Edge[] = [
  { id: 'e1', source: 'start', target: 'receive', ...EDGE_BASE },
  { id: 'e2', source: 'receive', target: 'stock', ...EDGE_BASE },
  { id: 'e3', source: 'stock', target: 'restock', label: 'No', ...EDGE_BASE },
  { id: 'e4', source: 'stock', target: 'ship', label: 'Yes', ...EDGE_BASE },
  { id: 'e5', source: 'restock', target: 'end', ...EDGE_BASE },
  { id: 'e6', source: 'ship', target: 'end', ...EDGE_BASE },
];

export function ReactFlowCanvas() {
  const [nodes, setNodes, onNodesChange] = useNodesState(INITIAL_NODES);
  const [edges, setEdges, onEdgesChange] = useEdgesState(INITIAL_EDGES);
  const [newLabel, setNewLabel] = useState('');

  const onConnect = useCallback(
    (connection: Connection) => setEdges((eds) => addEdge({ ...connection, ...EDGE_BASE }, eds)),
    [setEdges],
  );

  function addNode(kind: NodeKind) {
    const label =
      newLabel.trim() ||
      (kind === 'startEnd' ? 'Step' : kind === 'decision' ? 'Check?' : kind === 'action' ? 'Action' : 'Process');
    const id = `n-${Date.now()}`;
    setNodes((prev) => [
      ...prev,
      {
        id,
        position: { x: 180 + (prev.length % 4) * 50, y: 120 + (prev.length % 5) * 45 },
        data: { label },
        style: { ...NODE_STYLES[kind], width: 150, fontWeight: 600, textAlign: 'center' },
      },
    ]);
    setNewLabel('');
  }

  function removeSelected() {
    setNodes((prev) => prev.filter((n) => !n.selected));
    setEdges((prev) => prev.filter((e) => !e.selected));
  }

  function resetDemo() {
    setNodes(INITIAL_NODES);
    setEdges(INITIAL_EDGES);
  }

  function exportJson() {
    const payload = JSON.stringify({ nodes, edges }, null, 2);
    const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'rockai-flow.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-3">
      <div className="omni-card rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder="Node label…"
            className="w-40 rounded-lg border border-[#eceae6] bg-[#fafaf9] px-2.5 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-amber-400 focus:bg-white focus:outline-none"
          />
          <button
            type="button"
            onClick={() => addNode('startEnd')}
            className="inline-flex items-center gap-1 rounded-lg border-2 border-[#047857] bg-[#b2f5ea] px-2.5 py-1 text-[11px] font-semibold text-[#064e3b]"
          >
            <Plus className="h-3 w-3" /> Start/End
          </button>
          <button
            type="button"
            onClick={() => addNode('process')}
            className="inline-flex items-center gap-1 rounded-lg border-2 border-[#1d4ed8] bg-[#dbeafe] px-2.5 py-1 text-[11px] font-semibold text-[#1e3a8a]"
          >
            <Plus className="h-3 w-3" /> Process
          </button>
          <button
            type="button"
            onClick={() => addNode('decision')}
            className="inline-flex items-center gap-1 rounded-lg border-2 border-[#ea580c] bg-[#fed7aa] px-2.5 py-1 text-[11px] font-semibold text-[#7c2d12]"
          >
            <Plus className="h-3 w-3" /> Decision
          </button>
          <button
            type="button"
            onClick={() => addNode('action')}
            className="inline-flex items-center gap-1 rounded-lg border-2 border-[#15803d] bg-[#bbf7d0] px-2.5 py-1 text-[11px] font-semibold text-[#14532d]"
          >
            <Plus className="h-3 w-3" /> Action
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={removeSelected}
            className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-rose-700 hover:bg-rose-50"
          >
            <Trash2 className="h-3 w-3" /> Delete Selected
          </button>
          <button
            type="button"
            onClick={resetDemo}
            className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-700 hover:bg-stone-50"
          >
            <RotateCcw className="h-3 w-3" /> Reset
          </button>
          <button
            type="button"
            onClick={exportJson}
            className="inline-flex items-center gap-1 rounded-lg bg-[#c96d1b] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#b55e14]"
          >
            <Download className="h-3 w-3" /> Export JSON
          </button>
        </div>
      </div>

      <div className="h-[600px] w-full overflow-hidden rounded-2xl border border-[#eceae6] bg-[#f6f7f9] shadow-sm">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          fitView
          deleteKeyCode={['Backspace', 'Delete']}
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="#cbd5e1" />
          <MiniMap nodeStrokeWidth={3} zoomable pannable />
          <Controls />
        </ReactFlow>
      </div>
      <p className="text-[11px] text-zinc-500">
        Drag nodes to rearrange • Drag from a node dot to connect arrows • Select &amp; press Delete to remove.
      </p>
    </div>
  );
}

export default ReactFlowCanvas;
