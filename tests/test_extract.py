"""Extraction cases found by grading ten READMEs by hand (2026-12-22). Run: python3 -I tests/test_extract.py"""
import importlib.util
import pathlib
import unittest

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("build_feed", HERE.parent / "pipeline" / "build_feed.py")
bf = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bf)


def ex(text):
    return bf.extract(text, "https://github.com/o/r/blob/main/README.md")


class ExtractTest(unittest.TestCase):
    def test_window_in_a_table_is_not_an_os_limit(self):
        r = ex("Ships for Mac, Windows and Linux.\n| Screen frames | Every window | That app's windows only, the rest black |")
        self.assertEqual(r["os"]["only"], [])

    def test_macos_only_has_is_not_a_limit(self):
        r = ex("It runs on Windows and Linux too.\nA source build needs OpenSSL 3 (macOS only has LibreSSL).")
        self.assertEqual(r["os"]["only"], [])

    def test_only_support_linux_is_a_limit_and_quotes_the_words(self):
        r = ex("- More targets: a very long preamble about crates and architectures and operating systems across many words here? We currently only support x86-64 Linux with no glibc.")
        self.assertEqual(r["os"]["only_value"], "linux")
        self.assertIn("only support x86-64 Linux", r["os"]["only"][0]["quote"])

    def test_linux_program_with_docker_elsewhere(self):
        r = ex("Bob is a 64-bit Linux program, which is where it runs.\nOn a Mac the installer runs it through Docker, on Windows through WSL.")
        self.assertEqual(r["os"]["only_value"], "linux")
        self.assertEqual(len(r["os"]["only"]), 2)

    def test_no_gpu_means_not_required(self):
        self.assertEqual(ex("Static builds are 1.3 MB binaries (no GPU, 6-14 MB RAM).")["gpu"]["value"], "not_required")
        self.assertEqual(ex("The release binary renders on the CPU.")["gpu"]["value"], "not_required")

    def test_model_author_is_not_a_gpu_vendor(self):
        r = ex("Parakeet and Canary are by NVIDIA (CC BY 4.0), Whisper by OpenAI.\nWorks on Apple silicon Macs.")
        self.assertNotIn("vendors", r["gpu"])
        self.assertEqual(r["gpu"]["value"], "unknown")

    def test_amd_card_is_a_vendor(self):
        r = ex("Needs an NVIDIA RTX or AMD RX 6000+ GPU with 8 GB of VRAM.")
        self.assertEqual(sorted(r["gpu"]["vendors"]), ["amd", "nvidia"])


if __name__ == "__main__":
    unittest.main()
