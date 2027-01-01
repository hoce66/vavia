import os, subprocess, sys, unittest
from pathlib import Path
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
class BackendP0(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.api=Path(ROOT,'supabase/functions/vavia-api/index.ts').read_text()
        cls.migration=Path(ROOT,'supabase/migrations/20270101000000_vavia_backend_p0.sql').read_text()
    def test_minimum_excludes_shipping(self):
        self.assertIn('amount_stroops) - Number(order.shipping_stroops',self.api)
        self.assertIn('product_raised_stroops',self.api)
    def test_public_verified_only(self):
        self.assertGreaterEqual(self.api.count('.eq("on_chain_verified", true)'),5)
        self.assertIn('campaign?.on_chain_verified',self.api)
    def test_order_phase_deadline_and_tx(self):
        self.assertIn('chain.status !== "open"',self.api)
        self.assertIn('Math.floor(Date.now() / 1000) >= chain.deadline',self.api)
        self.assertIn('verifyLockTransaction(',self.api)
        self.assertIn('Separate orders require the lock tx_hash',self.api)
    def test_received_once_and_gated(self):
        self.assertIn('.is("received_at", null)',self.api)
        self.assertIn('Receipt can be confirmed after the order ships',self.api)
    def test_dispute_complete_chain_gates(self):
        self.assertIn('Resolve the dispute on-chain first',self.api)
        self.assertIn('Complete the campaign on-chain first',self.api)
        self.assertIn('verifySuccessfulTransaction',self.api)
    def test_display_metadata_frozen(self):
        self.assertIn('campaign display details are frozen',self.api)
    def test_separate_order_rpc_atomic(self):
        self.assertIn('vavia_insert_separate_order',self.api)
        self.assertIn('pg_advisory_xact_lock',self.migration)
        self.assertIn('prior verified total changed',self.migration)
        self.assertIn('to service_role',self.migration)
    def test_legacy_deploy_disabled(self):
        self.assertFalse(os.path.exists(os.path.join(ROOT,'render.yaml')))
        env={k:v for k,v in os.environ.items() if k!='VAVIA_ENABLE_LEGACY_BACKEND'}
        result=subprocess.run([sys.executable,os.path.join(ROOT,'server/app.py')],env=env,capture_output=True,text=True,timeout=10)
        self.assertNotEqual(result.returncode,0)
        self.assertIn('Legacy Vavia backend disabled',result.stderr+result.stdout)
if __name__=='__main__': unittest.main()
