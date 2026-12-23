import tempfile
import unittest
from pathlib import Path

from ultron_eval.calibrator import compute_router_calibration
from ultron_eval.evaluator import run_evaluation_payload


class TestEvaluator(unittest.TestCase):
    def test_approves_clean_response_and_records_telemetry(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            result = run_evaluation_payload(
                {
                    "project_root": str(root),
                    "task": "Implementar autenticacao JWT no modulo auth",
                    "response_text": "Implementada a autenticacao JWT no modulo auth com validacao de expiracao e refresh token.",
                    "changed_files": ["src/auth/jwt.ts"],
                    "allowed_scope": ["src/auth/"],
                    "provider": "claude",
                    "category": "implementation",
                }
            )
            self.assertEqual(result["decision"], "approve")
            self.assertGreaterEqual(result["total"], 80.0)
            self.assertIsNotNone(result["telemetry_event_id"])
            self.assertTrue((root / ".ultron" / "telemetry.sqlite").exists())

    def test_penalizes_sensitive_file_and_out_of_scope(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            result = run_evaluation_payload(
                {
                    "project_root": str(root),
                    "task": "Atualizar router",
                    "response_text": "Router atualizado com novos pesos.",
                    "changed_files": [".env", "packages/other/file.ts"],
                    "allowed_scope": ["packages/harness/"],
                    "record_telemetry": False,
                }
            )
            self.assertNotEqual(result["decision"], "approve")
            self.assertLess(result["level1_deterministic"], 50.0)

    def test_meta_harness_calibrator_computes_boosts(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run_evaluation_payload(
                {
                    "project_root": str(root),
                    "task": "Criar testes unitarios",
                    "response_text": "Criados testes unitarios completos cobrindo casos de borda.",
                    "changed_files": ["src/a.test.ts"],
                    "provider": "codex",
                    "category": "testing",
                }
            )
            cal = compute_router_calibration(root / ".ultron" / "telemetry.sqlite")
            self.assertIn("testing", cal["boosts_by_category"])
            self.assertIn("codex", cal["boosts_by_category"]["testing"])
            self.assertGreater(cal["boosts_by_category"]["testing"]["codex"], 0.0)


if __name__ == "__main__":
    unittest.main()
