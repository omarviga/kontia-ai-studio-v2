import type {ReactNode} from 'react';
import {useAuth} from '../contexts/AuthContext';
export function AccountingAccess({children}:{children:ReactNode}){const {activeRole}=useAuth();return ['owner','admin','accountant'].includes(activeRole??'')?<>{children}</>:<p role="alert" className="p-space-md">Tu rol no tiene permiso para consultar pólizas y archivos de contabilidad electrónica.</p>;}
