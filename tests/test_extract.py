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


    # Cases from the review of 2026-12-23.
    def test_decimal_ram_is_read_whole(self):
        self.assertEqual(ex("Peak footprint in the benchmark: `8.38 GB` RAM.")["ram_gb_min"]["value"], 8.38)

    def test_a_faq_question_is_not_a_gpu_need(self):
        r = ex("<summary><b>Do I need Three.js experience or a dedicated GPU?</b></summary>\nNo. It exports the MP4 on any standard laptop.")
        self.assertNotEqual(r["gpu"]["value"], "required")

    def test_binary_name_is_not_a_python_minimum(self):
        r = ex("No JVM, no Python and no project setup.\nOn each binary but python3.12 the output matched.")
        self.assertNotIn("python_min", r["runtimes"])
        self.assertEqual(ex("Requires Python 3.10 or later.")["runtimes"]["python_min"]["value"], "3.10")

    def test_cpu_path_softens_a_gpu_memory_need(self):
        r = ex("Runs on Apple silicon, NVIDIA, AMD, Vulkan or CPU.\nWhat each machine needs (about 13 GB of disk, from 8 GB of GPU memory).")
        self.assertEqual(r["gpu"]["value"], "mentioned")

    def test_a_browser_graphics_feature_is_not_a_gpu_need(self):
        r = ex("- Graphics: it needs WebGL2; NVIDIA and AMD on Windows and Mali on phones work.")
        self.assertNotEqual(r["gpu"]["value"], "required")

if __name__ == "__main__":
    unittest.main()
