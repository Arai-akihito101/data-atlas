import hashlib
import importlib.util
from pathlib import Path
import tempfile
import unittest
from zipfile import ZipFile

spec = importlib.util.spec_from_file_location("wdi_zip", Path(__file__).resolve().parents[2] / "scripts/import-wdi-zip.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class WdiZipTest(unittest.TestCase):
    def test_stage_approved_slice(self):
        code = "EG.ELC.ACCS.ZS"
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp) / "synthetic.zip"
            with ZipFile(target, "w") as bundle:
                bundle.writestr("WDICountry.csv", "Country Code,Short Name\nJPN,Japan\nDEU,Germany\n")
                bundle.writestr("WDISeries.csv", f"Series Code,Indicator Name\n{code},Electricity\n")
                bundle.writestr("WDIData.csv", "Country Name,Country Code,Indicator Name,Indicator Code,2021,2022\n"
                                f'"Japan, synthetic",JPN,Electricity,{code},0,\n')
            expected = hashlib.sha256(target.read_bytes()).hexdigest()
            staged = module.stage(target, expected, [code], ["JPN", "DEU"], 2021, 2022, [])
            self.assertEqual(staged["numeric_rows"], [[code, "JPN", 2021, 0]])
            self.assertEqual(staged["csv_blank_keys"], [[code, "JPN", 2022]])
            self.assertEqual(staged["missing_series_country_keys"], [(code, "DEU")])
            with self.assertRaisesRegex(ValueError, "SHA-256 differs"):
                module.stage(target, "0" * 64, [code], ["JPN"], 2021, 2022, [])
            with self.assertRaisesRegex(ValueError, "licensed"):
                module.stage(target, expected, ["IT.NET.USER.ZS"], ["JPN"], 2021, 2022, [])
            with self.assertRaisesRegex(ValueError, "licensed"):
                module.stage(target, expected, [code], ["JPN"], 2021, 2022, ["wdi-eg-elc-accs-zs"])


if __name__ == "__main__":
    unittest.main()
