fn main() {
    println!("cargo:rerun-if-changed=../../packages/i18n/locales");
    for locale in ["it", "en"] {
        for namespace in ["common", "shell"] {
            println!("cargo:rerun-if-changed=../../packages/i18n/locales/{locale}/{namespace}.json");
        }
    }
}
