import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def sections(text, heading):
    """Top-level `heading:` mapping of a Compose file, as {name: block text}."""
    body = re.search(rf'^{heading}:\n((?:[ \t#].*\n|\n)*)', text, re.M).group(1)
    blocks, name = {}, None
    for line in body.splitlines():
        match = re.match(r'^  ([A-Za-z0-9_-]+):\s*$', line)
        if match:
            name = match.group(1)
            blocks[name] = ''
        elif name:
            blocks[name] += line + '\n'
    return blocks


def attached(block):
    listed = re.search(r'^    networks:\n((?:      - .*\n)+)', block, re.M)
    return [line.strip()[2:] for line in listed.group(1).splitlines()] if listed else []


class ComposeNetworkTests(unittest.TestCase):
    """The console broker needs a way out to lab instances, and nothing else changes."""

    @classmethod
    def setUpClass(cls):
        cls.text = (ROOT / 'docker-compose.yml').read_text()
        cls.networks = sections(cls.text, 'networks')
        cls.services = sections(cls.text, 'services')

    def test_guacd_can_reach_instances_through_an_outbound_only_network(self):
        self.assertIn('console-egress', self.networks)
        self.assertNotIn('internal: true', self.networks['console-egress'])
        self.assertIn('enable_icc: "false"', self.networks['console-egress'])
        self.assertEqual(attached(self.services['guacd']), ['guacd-net', 'console-egress'])

    def test_only_guacd_is_on_the_outbound_network(self):
        users = [name for name, block in self.services.items() if 'console-egress' in attached(block)]
        self.assertEqual(users, ['guacd'])
        for overlay in ROOT.glob('compose*.yml'):
            self.assertNotIn('console-egress', overlay.read_text(), overlay.name)

    def test_broker_and_database_networks_stay_internal(self):
        for name in ('remote-broker', 'guacd-net', 'database'):
            self.assertIn('internal: true', self.networks[name], name)
        self.assertEqual(attached(self.services['guac-postgres']), ['database'])
        self.assertEqual(attached(self.services['guacamole']), ['remote-broker', 'guacd-net', 'database'])

    def test_guacd_and_the_broker_publish_nothing(self):
        for name in ('guacd', 'guacamole', 'guac-postgres', 'api'):
            self.assertNotIn('ports:', self.services[name], name)
            self.assertNotIn('network_mode', self.services[name], name)
        self.assertEqual([name for name, block in self.services.items() if 'ports:' in block], ['nginx'])
        for compose in [ROOT / 'docker-compose.yml', *ROOT.glob('compose*.yml')]:
            self.assertNotIn('4822', compose.read_text(), compose.name)

    def test_guacd_keeps_its_restrictions(self):
        guacd = self.services['guacd']
        for line in ('read_only: true', 'no-new-privileges:true', '- ALL'):
            self.assertIn(line, guacd)
        self.assertNotIn('privileged', guacd)
        self.assertNotIn('cap_add', guacd)


if __name__ == '__main__':
    unittest.main()
