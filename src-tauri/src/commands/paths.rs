//! Nombres que llegan de fuera (ids de coleccion, ficheros de un repositorio de
//! GitHub) y acaban en una ruta del disco. Sin esto, un `..\` en el nombre
//! escribe fuera de la carpeta que eligio la persona.
use std::path::{Component, Path, PathBuf};

/// Un unico nombre de fichero o carpeta: ni `..`, ni rutas, ni unidades.
pub fn safe_name(name: &str) -> Result<&str, String> {
    let mut parts = Path::new(name).components();
    let single = matches!(
        (parts.next(), parts.next()),
        (Some(Component::Normal(n)), None) if n == name
    );
    // En Windows `a.yaml:x` es un flujo oculto de `a.yaml`, no otro fichero.
    if !single || name.contains('\0') || (cfg!(windows) && name.contains(':')) {
        return Err(format!("Invalid file name: {name:?}"));
    }
    Ok(name)
}

/// `carpeta/fichero` separado por `/`, con cada tramo comprobado.
pub fn safe_join(dir: &str, relative: &str) -> Result<PathBuf, String> {
    let mut path = PathBuf::from(dir);
    for part in relative.split('/') {
        path.push(safe_name(part)?);
    }
    Ok(path)
}

/// Como `safe_join`, y ademas solo para ficheros de coleccion.
pub fn safe_yaml(dir: &str, relative: &str) -> Result<PathBuf, String> {
    let path = safe_join(dir, relative)?;
    match path.extension().and_then(|e| e.to_str()) {
        Some("yaml") | Some("yml") => Ok(path),
        _ => Err(format!("Not a collection file: {relative:?}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ordinary_names_are_accepted() {
        for n in ["api", "Mi colección", "v1.2", "..notes", "a..b"] {
            assert!(safe_name(n).is_ok(), "{n}");
        }
        assert_eq!(
            safe_yaml("base", "team/api.yaml").unwrap(),
            Path::new("base").join("team").join("api.yaml")
        );
    }

    #[test]
    fn names_that_leave_the_folder_are_rejected() {
        for n in ["", ".", "..", "../x", "/etc/x", "a/b", "a/", "a\0b"] {
            assert!(safe_name(n).is_err(), "{n:?}");
        }
        for n in ["../x.yaml", "a/../../x.yaml", "/x.yaml", "a//x.yaml"] {
            assert!(safe_yaml("base", n).is_err(), "{n:?}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_separators_and_drives_are_rejected() {
        for n in ["..\\x", "a\\b", "C:\\x", "C:x", "\\\\host\\share", "a.yaml:hidden"] {
            assert!(safe_name(n).is_err(), "{n:?}");
        }
    }

    #[test]
    fn only_collection_files_can_be_touched() {
        assert!(safe_yaml("base", "run.bat").is_err());
        assert!(safe_yaml("base", "api.yml").is_ok());
    }
}
