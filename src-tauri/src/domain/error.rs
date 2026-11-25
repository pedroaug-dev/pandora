use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum PandoraError {
    #[error("Arquivo ou pasta não encontrado: {0}")]
    NotFound(String),

    #[error("Entrada inválida: {0}")]
    InvalidInput(String),

    #[error("Motor externo ausente ({engine}): {hint}")]
    MissingEngine { engine: String, hint: String },

    #[error("Falha no processamento de PDF: {0}")]
    Pdf(String),

    #[error("Falha no processamento de imagem: {0}")]
    Image(String),

    #[error("Falha na compactação/extração: {0}")]
    Archive(String),

    #[error("Falha no processamento de mídia: {0}")]
    Media(String),

    #[error("Falha na conversão de dados: {0}")]
    Data(String),

    #[error("Falha na integração com Windows: {0}")]
    Windows(String),

    #[error("Erro de E/S: {0}")]
    Io(#[from] std::io::Error),

    #[error("Erro de serialização: {0}")]
    Serde(#[from] serde_json::Error),
}

#[derive(Debug, Serialize)]
pub struct ErrorPayload {
    pub code: String,
    pub message: String,
}

impl Serialize for PandoraError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        let code = match self {
            PandoraError::NotFound(_) => "NOT_FOUND",
            PandoraError::InvalidInput(_) => "INVALID_INPUT",
            PandoraError::MissingEngine { .. } => "MISSING_ENGINE",
            PandoraError::Pdf(_) => "PDF_ERROR",
            PandoraError::Image(_) => "IMAGE_ERROR",
            PandoraError::Archive(_) => "ARCHIVE_ERROR",
            PandoraError::Media(_) => "MEDIA_ERROR",
            PandoraError::Data(_) => "DATA_ERROR",
            PandoraError::Windows(_) => "WINDOWS_ERROR",
            PandoraError::Io(_) => "IO_ERROR",
            PandoraError::Serde(_) => "SERDE_ERROR",
        };
        let payload = ErrorPayload {
            code: code.to_string(),
            message: self.to_string(),
        };
        payload.serialize(serializer)
    }
}

pub type PandoraResult<T> = Result<T, PandoraError>;
