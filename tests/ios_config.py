"""Validate public app configuration without an Apple toolchain."""
from pathlib import Path
import runpy
import unittest

config = runpy.run_path(str(Path(__file__).resolve().parents[1] / "tools" / "ios_config.py"))["configuration"]


class ConfigurationTests(unittest.TestCase):
    def test_guest_build(self):
        self.assertEqual(config({}), {"PiloServer": ""})

    def test_google_requires_both_ids(self):
        env = {"PILO_SERVER_URL": "https://api.example.org/",
               "PILO_GOOGLE_IOS_CLIENT_ID": "123-ios.apps.googleusercontent.com"}
        with self.assertRaises(ValueError):
            config(env)
        env["PILO_GOOGLE_CLIENT_ID"] = "123-api.apps.googleusercontent.com"
        env["PILO_GOOGLE_CLIENT_SECRET"] = "must never be included"
        app = config(env)
        self.assertEqual(app["PiloServer"], "https://api.example.org")
        self.assertEqual(app["GIDServerClientID"], env["PILO_GOOGLE_CLIENT_ID"])
        self.assertEqual(app["CFBundleURLTypes"][0]["CFBundleURLSchemes"],
                         ["com.googleusercontent.apps.123-ios"])
        self.assertNotIn("must never be included", str(app))

    def test_reject_bad_origins(self):
        for server in ("http://example.com", "https://example.com/account", "https://name@example.com",
                       "https://example.org?token=abc", "https://example.org#section"):
            with self.subTest(server=server), self.assertRaises(ValueError):
                config({"PILO_SERVER_URL": server})


if __name__ == "__main__":
    unittest.main()
