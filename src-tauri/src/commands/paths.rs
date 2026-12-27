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

/// Escribe entero o no escribe: un cierre a mitad no deja el fichero cortado.
pub fn write_atomic(path: &Path, content: &str) -> std::io::Result<()> {
    // Si es un enlace se cambia su destino, no el enlace.
    let target = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    // La extension deja de ser .yaml: nadie lo lee como una coleccion.
    let mut tmp = target.clone().into_os_string();
    tmp.push(format!(".{}.tmp", uuid::Uuid::new_v4()));
    let tmp = PathBuf::from(tmp);
    let replaced = (|| {
        let mut file = std::fs::File::create(&tmp)?;
        std::io::Write::write_all(&mut file, content.as_bytes())?;
        file.sync_all()?;
        drop(file);
        if let Ok(meta) = std::fs::metadata(&target) {
            std::fs::set_permissions(&tmp, meta.permissions())?;
        }
        std::fs::rename(&tmp, &target)
    })();
    if replaced.is_err() {
        std::fs::remove_file(&tmp).ok();
        // Otro programa lo tiene abierto, o la carpeta no deja crear ficheros.
        return std::fs::write(&target, content);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writing_replaces_the_file_and_leaves_nothing_else() {
        let dir = std::env::temp_dir().join(format!("flux_atomic_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("api.yaml");
        write_atomic(&path, "a longer first version").unwrap();
        write_atomic(&path, "second").unwrap();
        let content = std::fs::read_to_string(&path).unwrap();
        let count = std::fs::read_dir(&dir).unwrap().count();
        std::fs::remove_dir_all(&dir).ok();
        assert_eq!((content.as_str(), count), ("second", 1));
    }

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
