import tempfile
import unittest
from pathlib import Path

from ultron_memory.mcp_server import handle_rpc_message
from ultron_memory.store import MemoryStore


class TestMemoryStoreAndMcp(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "memory.sqlite"
        self.store = MemoryStore(self.db_path)
        self.store.set_meta("project_name", "Ultron")

    def tearDown(self) -> None:
        self.store.close()
        self.tmp.cleanup()

    def test_decisions_checkpoints_fts_and_dlp(self) -> None:
        dec = self.store.log_decision(
            title="Usar SQLite + FTS5",
            rationale="Sem dependencias externas; chave teste sk-ant-abcdefghijklmnopqrstuvwxyz12345",
            provider="claude",
        )
        self.assertNotIn("sk-ant-", dec["rationale"])
        self.assertIn("[REDACTED:ANTHROPIC_KEY]", dec["rationale"])

        self.store.save_checkpoint(
            summary="Implementado servidor MCP stdio",
            provider="claude",
            next_steps=["Criar CLI TypeScript"],
            touched_files=["services/memory-rag/ultron_memory/mcp_server.py"],
        )

        hits = self.store.search_memory("SQLite")
        self.assertEqual(len(hits), 1)
        self.assertEqual(hits[0]["entity_type"], "decision")

        handoff = self.store.prepare_handoff("gemini", "Adicionar embeddings locais")
        self.assertIn("GEMINI", handoff["markdown"])
        self.assertIn("Implementado servidor MCP stdio", handoff["markdown"])

    def test_mcp_protocol_initialize_and_tools(self) -> None:
        init_res = handle_rpc_message(self.store, {"jsonrpc": "2.0", "id": 1, "method": "initialize"})
        self.assertIsNotNone(init_res)
        assert init_res is not None
        self.assertEqual(init_res["result"]["serverInfo"]["name"], "ultron-memory-rag")

        list_res = handle_rpc_message(self.store, {"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
        assert list_res is not None
        tool_names = [t["name"] for t in list_res["result"]["tools"]]
        self.assertIn("prepare_handoff", tool_names)
        self.assertIn("save_checkpoint", tool_names)
        self.assertIn("index_codebase", tool_names)
        self.assertIn("search_codebase_rag", tool_names)

    def test_hybrid_rag_indexing_and_search(self) -> None:
        sample_dir = Path(self.tmp.name) / "repo"
        sample_dir.mkdir()
        (sample_dir / "router.ts").write_text(
            "export function routeTask(task: string) { return 'claude'; }\n",
            encoding="utf-8",
        )
        (sample_dir / ".env").write_text("SECRET_KEY=supersecretvalue123456\n", encoding="utf-8")

        stats = self.store.rag.index_codebase(sample_dir)
        self.assertEqual(stats["files_indexed"], 1)
        self.assertGreaterEqual(stats["chunks_indexed"], 1)

        hits = self.store.rag.search("routeTask")
        self.assertEqual(len(hits), 1)
        self.assertEqual(hits[0]["file_path"], "router.ts")

    def test_persistent_sessions_auto_compaction_and_search(self) -> None:
        sess = self.store.create_session(title="Nova Sessão", provider="claude")
        sid = sess["id"]

        for i in range(12):
            role = "user" if i % 2 == 0 else "assistant"
            self.store.append_session_message(
                session_id=sid,
                role=role,
                content=f"Mensagem turno {i + 1} sobre autenticacao JWT e refresh tokens",
                provider="claude" if role == "assistant" else None,
            )

        ctx = self.store.get_session_context(sid, recent_window=6)
        self.assertEqual(ctx["total_messages"], 12)
        self.assertEqual(len(ctx["recent_messages"]), 6)
        self.assertTrue(len(ctx["summary"]) > 0)

        hits = self.store.search_sessions("JWT")
        self.assertGreaterEqual(len(hits), 1)

        deleted = self.store.delete_session(sid)
        self.assertTrue(deleted["deleted"])


if __name__ == "__main__":
    unittest.main()
