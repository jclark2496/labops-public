from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]


class LanProxyConfigTests(unittest.TestCase):
    def test_caddy_never_attempts_automatic_root_installation(self):
        caddyfile = (ROOT / "caddy" / "Caddyfile").read_text()
        self.assertTrue(caddyfile.lstrip().startswith("{"))
        self.assertIn("\n\tskip_install_trust\n", caddyfile)

    def test_pairing_ui_names_the_packaged_operator_command(self):
        html = (ROOT / "nginx" / "html" / "index.html").read_text()
        self.assertIn("<code>make lan-pairing</code>", html)
        self.assertNotIn("scripts/setup-pairing.py", html)

    def test_setup_username_pattern_is_valid_under_html_pattern_v_mode(self):
        html = (ROOT / "nginx" / "html" / "index.html").read_text()
        self.assertIn('pattern="[A-Za-z0-9](?:[A-Za-z0-9._]|-){2,62}"', html)
        self.assertNotIn('pattern="[A-Za-z0-9][A-Za-z0-9._-]{2,62}"', html)

    def test_nondefault_https_port_is_forwarded_to_caddys_listener(self):
        compose = (ROOT / "compose.lan.yml").read_text()
        self.assertIn(
            '${LABOPS_HTTPS_PORT:-443}:${LABOPS_HTTPS_PORT:-443}', compose
        )

    def test_caddy_preserves_client_authority_for_fixed_origin_checks(self):
        caddyfile = (ROOT / "caddy" / "Caddyfile").read_text()
        self.assertNotIn("header_up Host", caddyfile)


if __name__ == "__main__":
    unittest.main()